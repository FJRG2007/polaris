/**
 * Address intelligence: deciding who the edge blocks on sight, and publishing that
 * decision to it.
 *
 * Three sources feed one list. Jails ban an address for what it did (see
 * waf-ban-service). Feeds are bulk lists Polaris fetches - the Tor exit list today.
 * Reputation providers are asked about addresses that actually show up in traffic,
 * and their verdicts are cached as ordinary bans.
 *
 * All three converge on a snapshot file the edge guard mounts read-only and holds in
 * memory. Nothing here is on the request path: a provider being slow, a feed being
 * unreachable, or Polaris being down entirely cannot delay or unblock a single
 * request - the guard keeps enforcing the last snapshot it read.
 */

import { isOwnNetworkAddress, readOwnNetworks } from "@/lib/own-networks";
import { prisma } from "@polaris/db";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { verifyIp } from "@/lib/integrations/dymo";
import { goneAccounts } from "@/lib/gone-accounts";
import { EDGE_TOKEN_AWAY_SECONDS } from "@polaris/core/waf";
import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import { getSetting, setSetting } from "@/lib/setting-store";
import type { BudgetedProvider } from "@/lib/reputation-budget";
import { providerPaused, takeServedLookup } from "@/lib/integrations/provider-pause";
import { readDymoConfig } from "@/lib/integrations/registry";
import { rememberedVerdict, rememberVerdict } from "@/lib/address-reputation";
import { getIntegrationSecret, getIntegrationState } from "@/lib/integration-service";
import { checkCriminalIp } from "@/lib/integrations/criminalip";
import { readCriminalIpConfig } from "@/lib/integrations/criminalip-rules";
import {
    buildWafIntel,
    isCarrierGradeNat,
    parseWafProtections,
    wafIntelCause,
    type WafIntelEntry,
    type WafIntelReason
} from "@polaris/core";

/** Where the snapshot is written. Mounted read-only into the edge guard as
 *  POLARIS_EDGE_INTEL_FILE. Kept out of Traefik's own dynamic directory on purpose:
 *  the file provider there parses every .json it finds and would log this one as a
 *  broken route config. */
export function snapshotPath(): string {
    return process.env.POLARIS_EDGE_INTEL_FILE ?? "/edge-intel/waf-intel.json";
}

/** The Tor exit list, which is the one feed shipped today. Public, unauthenticated,
 *  one address per line. */
const TOR_FEED_ID = "tor";
const TOR_EXIT_LIST_URL = "https://check.torproject.org/torbulkexitlist";

/** How long a fetched feed is trusted before a refresh is attempted. Tor exits turn
 *  over on the order of hours, so this is frequent enough to matter and rare enough
 *  to be a non-event. */
const FEED_TTL_MS = 60 * 60 * 1000;

/** Reputation verdicts are cached as bans with this lifetime; an address that is
 *  still bad will be asked about again after it lapses. */
const REPUTATION_TTL_MS = 6 * 60 * 60 * 1000;

/** Never ask a provider about an address that cannot be reached from outside. */
function routable(ip: string): boolean {
    return !(
        ip.startsWith("10.") ||
        ip.startsWith("192.168.") ||
        ip.startsWith("127.") ||
        ip.startsWith("169.254.") ||
        ip === "::1" ||
        isContainerAddress(ip) ||
        isCarrierGradeNat(ip) ||
        /^f[cd]/i.test(ip) ||
        /^fe[89ab]/i.test(ip)
    );
}

/** Whether a feed is switched on, and the addresses it last returned. */
export async function getWafFeed(id: string) {
    return prisma.wafIpFeed.findUnique({ where: { id } });
}

/**
 * Whether a feed is enforced, given its row or the absence of one.
 *
 * Absence means on. Nothing legitimate reaches a home server from a Tor exit node, and
 * a protection that only exists once somebody finds the switch protects the people who
 * were already looking. An operator who wants Tor traffic turns it off and the row
 * records that, which is why absence can safely be read as the default rather than as
 * "never decided".
 */
export function wafFeedEnabled(feed: { readonly enabled: boolean } | null): boolean {
    return feed?.enabled ?? true;
}

/** Turn a feed on or off. Turning it on refreshes immediately so the operator sees
 *  a count rather than an empty list they have to wait out. */
export async function setWafFeedEnabled(id: string, enabled: boolean): Promise<void> {
    await prisma.wafIpFeed.upsert({
        where: { id },
        create: { id, enabled },
        update: { enabled }
    });
    if (enabled) await refreshWafFeeds(true);
    await publishWafIntel();
}

/**
 * Refresh every enabled feed whose copy has aged out. A failure is recorded on the
 * row and the previous list is kept: an unreachable torproject.org must not silently
 * unblock every exit node.
 */
export async function refreshWafFeeds(force = false): Promise<void> {
    const feed = await prisma.wafIpFeed.findUnique({ where: { id: TOR_FEED_ID } });
    if (!wafFeedEnabled(feed)) return;
    const age = feed?.fetchedAt ? Date.now() - feed.fetchedAt.getTime() : Infinity;
    if (!force && age < FEED_TTL_MS) return;
    try {
        const response = await fetch(TOR_EXIT_LIST_URL, {
            signal: AbortSignal.timeout(20_000),
            headers: { accept: "text/plain" }
        });
        if (!response.ok) throw new Error(`the exit list responded ${response.status}`);
        const entries = (await response.text())
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line !== "" && !line.startsWith("#"));
        if (entries.length === 0) throw new Error("the exit list came back empty");
        // Upserted rather than updated: the feed is on before anyone has saved a row
        // for it, so the first successful fetch is what creates one.
        const fetched = { entries: JSON.stringify(entries), fetchedAt: new Date(), error: null };
        await prisma.wafIpFeed.upsert({
            where: { id: TOR_FEED_ID },
            create: { id: TOR_FEED_ID, enabled: true, ...fetched },
            update: fetched
        });
    } catch (caught) {
        const message = caught instanceof Error ? caught.message : "the refresh failed";
        await prisma.wafIpFeed.upsert({
            where: { id: TOR_FEED_ID },
            create: { id: TOR_FEED_ID, enabled: true, error: message },
            update: { error: message }
        });
    }
}

/** One reputation provider, reduced to the only thing the firewall needs from it. */
interface ReputationProvider {
    readonly slug: BudgetedProvider;
    /** The deny rules the operator set, carried so a verdict can be remembered
     *  against them - a cached answer to a different question is not an answer. */
    readonly deny: readonly string[];
    check(ip: string): Promise<{ allow: boolean; reasons: string[] }>;
}

/** The providers the operator has connected and switched on, in the order they are
 *  asked. An empty list means reputation is simply not part of the firewall. */
async function reputationProviders(): Promise<ReputationProvider[]> {
    const providers: ReputationProvider[] = [];

    const dymo = await getIntegrationState("dymo");
    if (dymo?.enabled && !(await providerPaused("dymo"))) {
        const config = readDymoConfig(dymo.config);
        const apiKey = await getIntegrationSecret("dymo");
        if (apiKey && config.deny.length > 0) {
            providers.push({
                slug: "dymo",
                deny: config.deny,
                check: (ip) => verifyIp(apiKey, ip, config.deny)
            });
        }
    }

    const criminalIp = await getIntegrationState("criminalip");
    if (criminalIp?.enabled && !(await providerPaused("criminalip"))) {
        const config = readCriminalIpConfig(criminalIp.config);
        const apiKey = await getIntegrationSecret("criminalip");
        if (apiKey && config.deny.length > 0) {
            providers.push({
                slug: "criminalip",
                deny: config.deny,
                check: (ip) => checkCriminalIp(apiKey, ip, config.deny)
            });
        }
    }

    return providers;
}

/**
 * Ask the configured reputation providers about addresses seen in traffic, and
 * record a ban for the ones they flag.
 *
 * Only addresses nothing is known about are asked about, and only a bounded
 * number per pass, because a provider charges per lookup and a traffic spike must
 * not turn into a bill. The first provider to flag an address ends the question
 * for it. Failures are ignored entirely: not knowing whether an address is bad is
 * the same as not blocking it, which is the only safe direction for something
 * that runs unattended.
 *
 * "Nothing is known" used to mean "has no ban", which quietly meant every address
 * that came back clean was asked about again on the next pass - thirty seconds
 * later, over a log window that had barely changed. The clean answers are now
 * remembered too, which is the difference between a lookup per address and a
 * lookup per address per pass.
 */
export async function checkReputation(ips: readonly string[]): Promise<void> {
    const providers = await reputationProviders();
    if (providers.length === 0) return;

    const candidates = [...new Set(ips.filter(routable))];
    if (candidates.length === 0) return;
    const banned = new Set(
        (
            await prisma.wafBan.findMany({
                where: { ip: { in: candidates } },
                select: { ip: true }
            })
        ).map((row) => row.ip)
    );
    // The same rule the jails follow: an address somebody is signed in from, or
    // signed in from this month, is not banned on a provider's say-so. A reputation verdict on a shared address -
    // a VPN, WARP, a relay, a carrier's NAT - is about other people on it, and banning
    // it took the instance away from the member using it.
    // Imported when needed: both reach the request context and the audit log, which
    // nothing else in this module does and which its callers should not have to load.
    const { addressesTrusted } = await import("@/lib/address-accounts");
    const signedIn = await addressesTrusted(candidates.filter((ip) => !banned.has(ip)));

    let asked = 0;
    for (const ip of candidates) {
        if (asked >= REPUTATION_BATCH) break;
        if (banned.has(ip) || signedIn.has(ip)) continue;
        for (const provider of providers) {
            const remembered = await rememberedVerdict(ip, provider.slug, provider.deny);
            if (remembered) {
                if (remembered.allow) continue;
                await recordWafBan({
                    ip,
                    reason: "reputation",
                    source: provider.slug,
                    note: remembered.reason ?? "flagged",
                    until: new Date(Date.now() + REPUTATION_TTL_MS)
                });
                break;
            }
            if (!(await takeServedLookup(provider.slug, SWEEP_SHARE))) continue;
            try {
                asked += 1;
                const { allow, reasons } = await provider.check(ip);
                await rememberVerdict(ip, provider.slug, provider.deny, {
                    allow,
                    reason: reasons[0] ?? null
                });
                if (allow) continue;
                await recordWafBan({
                    ip,
                    reason: "reputation",
                    source: provider.slug,
                    note: reasons[0] ?? "flagged",
                    until: new Date(Date.now() + REPUTATION_TTL_MS)
                });
                break;
            } catch {
                // A provider that cannot answer does not get to block anyone, and does
                // not stop the next one from being asked. Nothing is remembered
                // either: an outage is not a verdict.
            }
        }
    }
}

/** Lookups per pass. A provider is billed per call and a spike must not become a
 *  bill; anything not asked about this time is asked about next time. */
const REPUTATION_BATCH = 25;

/** The part of each provider's budget the sweep may use. It can wait for the next
 *  pass; a visitor at a share link and a message being filed cannot. */
const SWEEP_SHARE = 0.5;

export interface WafBanInput {
    readonly ip: string;
    readonly reason: WafIntelReason;
    readonly source: string;
    readonly note?: string;
    /** Null for an entry that stands until it is removed by hand. */
    readonly until: Date | null;
    /** Answer it with the browser check rather than a refusal. */
    readonly challenge?: boolean;
}

/**
 * Record a ban, counting it as a repeat if the address has been here before. The
 * offense count is what makes the next ban longer, so it is kept even after a ban
 * lapses - the row stays, holding an expiry in the past, until it is pruned.
 */
export async function recordWafBan(input: WafBanInput): Promise<void> {
    // Every path that bans comes through here - jails, anomalies, reputation, the SSH
    // watcher, the operator's own button - so this is where "never ban this address"
    // is answered. Each caller filtering its own candidates first is how one of them
    // ends up not doing it, and the address that gets through is by definition the one
    // somebody trusted enough to say so.
    if ((await wafTrustedAddresses()).includes(input.ip)) return;
    // A container network's address is a Docker gateway standing in for whoever came
    // through it, so a detector banning it bans them all. Only the operator may.
    if (input.reason !== "manual" && isContainerAddress(input.ip)) return;
    // The same for this box's own LAN and its router: behind hairpin NAT every LAN
    // client arrives as the router, so a detector banning it bans the household.
    if (input.reason !== "manual" && isOwnNetworkAddress(input.ip, await readOwnNetworks())) {
        return;
    }
    const existing = await prisma.wafBan.findUnique({
        where: { ip: input.ip },
        select: { until: true, offences: true }
    });
    // A ban that is still running is extended, not re-counted: one jail firing twice
    // inside its own window is one offense, not two. A permanent ban is always still
    // running - without that, re-detecting it on every pass would count an offense
    // every thirty seconds for as long as the evidence stayed in the log window.
    const stillRunning =
        existing !== null && (existing.until === null || existing.until > new Date());
    const offences = existing ? existing.offences + (stillRunning ? 0 : 1) : 1;
    await prisma.wafBan.upsert({
        where: { ip: input.ip },
        create: {
            ip: input.ip,
            reason: input.reason,
            source: input.source,
            note: input.note ?? null,
            until: input.until,
            challenge: input.challenge ?? false
        },
        update: {
            reason: input.reason,
            source: input.source,
            note: input.note ?? null,
            until: input.until,
            challenge: input.challenge ?? false,
            offences
        }
    });
}

/** The ban held against one address, for the screen that has to say why it is being
 *  turned away. Expired rows are returned too: "banned until 04:20, and it is 04:25"
 *  answers the question, and "no ban" in front of somebody who was just blocked does
 *  not. */
export async function wafBanFor(ip: string) {
    return prisma.wafBan.findUnique({
        where: { ip },
        select: {
            reason: true,
            source: true,
            note: true,
            until: true,
            offences: true,
            createdAt: true
        }
    });
}

/**
 * Lift the automatic ban on the address an account just signed in from.
 *
 * Signing in is the evidence the ban lacked: a person with an account is on that
 * address. Two kinds are lifted, the same two the edge's block page offers a sign-in
 * for (`signInLiftsBan`):
 *
 *   - reputation, which is a provider's verdict about whoever else shares the address;
 *   - a jail ban that expires by itself. The jails count paths and failures, and the
 *     person they caught first was the operator browsing their own Marketplace.
 *
 * Kept where it is: a permanent ban (a credential probe), Tor, and an operator's own
 * manual entry. And a jail ban is only lifted by an account that existed before the
 * ban did, in good standing - otherwise a scanner that can register would sign up and
 * walk out of its own ban. An accepted invite is the operator vouching for the
 * person, so it lifts both. Recorded in the audit log against the account, so the
 * operator can see why a ban disappeared. Never throws - signing in must not fail
 * because the firewall could not be updated.
 */
export async function liftBanOnSignIn(
    ip: string | null | undefined,
    userId: string,
    via: "sign-in" | "invite" = "sign-in"
): Promise<boolean> {
    if (!ip) return false;
    try {
        const ban = await prisma.wafBan.findUnique({
            where: { ip },
            select: { reason: true, source: true, note: true, until: true, createdAt: true }
        });
        if (!ban || (ban.reason !== "reputation" && ban.reason !== "ban")) return false;
        if (ban.until === null) {
            if (ban.reason === "ban") return false;
        } else if (ban.until <= new Date()) return false;
        if (ban.reason === "ban" && via === "sign-in") {
            const account = await prisma.user.findUnique({
                where: { id: userId },
                select: { createdAt: true, bannedAt: true }
            });
            if (!account || account.bannedAt !== null) return false;
            if (ban.createdAt && account.createdAt >= ban.createdAt) return false;
        }
        const { count } = await prisma.wafBan.deleteMany({ where: { ip, reason: ban.reason } });
        if (count === 0) return false;
        await publishWafIntel();
        const { recordAudit } = await import("@/lib/audit-service");
        await recordAudit({
            actorId: userId,
            action: "waf.ban.lift.signin",
            targetType: "ip",
            targetId: ip,
            metadata: { via, reason: ban.reason, source: ban.source, note: ban.note }
        });
        return true;
    } catch (caught) {
        console.error(
            "polaris: could not lift a ban after a sign-in:",
            caught instanceof Error ? caught.message : caught
        );
        return false;
    }
}

/** Lift a ban by hand. */
export async function removeWafBan(ip: string): Promise<void> {
    await removeWafBans([ip]);
}

/** Lift every ban held against these addresses, and republish once rather than per
 *  address - the edge reads a snapshot, not a stream of edits. */
export async function removeWafBans(ips: readonly string[]): Promise<number> {
    if (ips.length === 0) return 0;
    const { count } = await prisma.wafBan.deleteMany({ where: { ip: { in: [...new Set(ips)] } } });
    await publishWafIntel();
    return count;
}

const IGNORE_KEY = "waf.jails.ignore";

/** Docker's default bridge range. */
export function isContainerAddress(ip: string): boolean {
    return /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
}

/** The addresses the firewall never bans, whatever they do. Loopback is here from the
 *  start: banning it would take out the instance's own health checks. */
export const ALWAYS_IGNORED = ["127.0.0.1", "::1"];

/** The addresses an operator has marked as theirs. */
export async function getWafIgnoreList(): Promise<string[]> {
    const raw = await getSetting(IGNORE_KEY);
    try {
        const parsed: unknown = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed)
            ? parsed.filter((ip): ip is string => typeof ip === "string")
            : [];
    } catch {
        return [];
    }
}

/**
 * Replace the list of addresses the firewall leaves alone.
 *
 * Trusting an address lifts whatever ban it is already serving, which is the whole
 * point of the button and was not what it did: the flag only told the detectors to
 * stop judging it from then on, so the row already written kept the operator locked
 * out of their own instance and the screen said they had fixed it. An address cannot
 * be both trusted and blocked, and of the two, the one they just asked for wins.
 */
export async function setWafIgnoreList(entries: readonly string[]): Promise<void> {
    const trusted = [...new Set(entries)];
    await setSetting(IGNORE_KEY, JSON.stringify(trusted));
    await removeWafBans(trusted);
}

/** Every address the firewall leaves alone: loopback plus whatever the operator
 *  added. One list rather than two, because "never ban this" is one decision and an
 *  address the jails spare has no business being reported as an anomaly either. */
export async function wafTrustedAddresses(): Promise<string[]> {
    return [...ALWAYS_IGNORED, ...(await getWafIgnoreList())];
}

/** Active bans, newest first, for the firewall page. */
export async function listWafBans(limit = 100) {
    return prisma.wafBan.findMany({
        where: { OR: [{ until: null }, { until: { gt: new Date() } }] },
        orderBy: { updatedAt: "desc" },
        take: limit
    });
}

/** How many times each of these addresses has been banned before. */
export async function priorBanCounts(ips: readonly string[]): Promise<Record<string, number>> {
    if (ips.length === 0) return {};
    const rows = await prisma.wafBan.findMany({
        where: { ip: { in: [...new Set(ips)] } },
        select: { ip: true, offences: true }
    });
    return Object.fromEntries(rows.map((row) => [row.ip, row.offences]));
}

/** Drop rows for bans that lapsed long enough ago that their offense history no
 *  longer says anything useful. */
const HISTORY_RETENTION_MS = 30 * 24 * 3600 * 1000;

export async function pruneWafBans(): Promise<void> {
    await prisma.wafBan.deleteMany({
        where: { until: { lt: new Date(Date.now() - HISTORY_RETENTION_MS) } }
    });
}

/**
 * Write the snapshot the edge reads.
 *
 * Written to a temporary name and renamed into place, because the guard may read the
 * file at any moment and a half-written one would parse as garbage. Rename is atomic
 * on the same filesystem, so the guard sees either the old snapshot or the new one.
 */
export async function publishWafIntel(): Promise<void> {
    const now = Date.now();
    const entries: [string, WafIntelEntry][] = [];

    const bans = await prisma.wafBan.findMany({
        where: { OR: [{ until: null }, { until: { gt: new Date(now) } }] },
        select: { ip: true, reason: true, source: true, note: true, until: true, challenge: true }
    });
    for (const ban of bans) {
        // Worked out on every publish rather than stored, so a ban recorded before
        // the block page could name its cause gets one on the next snapshot.
        const cause = wafIntelCause(ban);
        entries.push([
            ban.ip,
            {
                reason: (ban.reason as WafIntelReason) ?? "ban",
                until: ban.until ? ban.until.getTime() : null,
                ...(ban.note ? { note: ban.note } : {}),
                ...(ban.challenge ? { challenge: true } : {}),
                ...(cause ? { cause } : {})
            }
        ]);
    }

    const feed = await prisma.wafIpFeed.findUnique({ where: { id: TOR_FEED_ID } });
    if (feed && wafFeedEnabled(feed)) {
        for (const ip of parseEntries(feed.entries)) {
            // A jail ban says more than "this is a Tor exit", so it wins the slot.
            entries.push([ip, { reason: "tor", until: null }]);
        }
    }

    // Accounts Polaris has re-decided recently enough that a live edge token could
    // still be asserting the old answer: membership moved, banned, sessions revoked.
    // Bounded by the longest a token lets anybody in rather than kept - an older stamp can
    // only concern tokens that are already over, and this file is read on the hot path.
    const movedSince = new Date(now - EDGE_TOKEN_AWAY_SECONDS * 1000);
    const moved = await prisma.user.findMany({
        where: { principalsMovedAt: { gt: movedSince } },
        select: { id: true, principalsMovedAt: true }
    });
    const gone = await goneAccounts(now);

    const lists = await prisma.wafIpList.findMany({ select: { id: true, entries: true } });
    const certs = await prisma.wafClientCert.findMany({
        where: { revokedAt: null, expiresAt: { gt: new Date(now) } },
        select: { fingerprint: true, scopeType: true, scopeId: true }
    });

    // The column is JSON written by `JSON.stringify`, so a list with something in it
    // appears exactly like this.
    const listing = await prisma.wafRule.findMany({
        where: { protections: { contains: '"endpoints":[{' } },
        select: { scopeType: true, scopeId: true, protections: true }
    });

    // Later entries overwrite earlier ones in buildWafIntel's map, so bans are added
    // after the feed rather than before it.
    const snapshot = buildWafIntel(
        [...entries].reverse(),
        now,
        [
            ...moved.map((user) => [user.id, user.principalsMovedAt?.getTime() ?? 0] as const),
            ...gone
        ],
        lists.map((list) => [list.id, parseEntries(list.entries)] as const),
        certs.map((cert) => [cert.fingerprint, `${cert.scopeType}:${cert.scopeId}`] as const),
        listing.map(
            (rule) =>
                [
                    `${rule.scopeType}:${rule.scopeId}`,
                    parseWafProtections(rule.protections).endpoints
                ] as const
        )
    );
    const path = snapshotPath();
    const json = JSON.stringify(snapshot);
    // The guard reads the file again whenever it is written, so one that would say the
    // same is left alone. What is on disk decides: a volume that was recreated is empty.
    const fingerprint = intelFingerprint(snapshot);
    const onDisk = await stat(path).then(
        (info) => info.mtimeMs,
        () => null
    );
    if (onDisk !== null && written?.fingerprint === fingerprint && written.mtimeMs === onDisk) {
        void pushIntelToServers(json, snapshot);
        return;
    }
    try {
        await mkdir(dirname(path), { recursive: true });
        const temporary = join(dirname(path), `.waf-intel.${process.pid}.tmp`);
        await writeFile(temporary, json, "utf8");
        await rename(temporary, path);
        written = { fingerprint, mtimeMs: (await stat(path)).mtimeMs };
    } catch (caught) {
        console.error(
            "polaris: publishing the firewall's address list failed:",
            caught instanceof Error ? caught.message : caught
        );
    }
    // Not awaited: callers include the operator's own firewall clicks, and a server
    // that is asleep must not hold one for an SSH timeout. Every server is tried, each
    // on its own, and one that is asleep costs nothing but its own warning.
    void pushIntelToServers(json, snapshot);
}

/** The setting that remembers what each server was last given, so a tick that
 *  changed nothing opens no connection anywhere. */
const pushedIntelKey = (hostId: string): string => `waf.intel.pushed.${hostId}`;

/** What this process last wrote, and when the disk says it did. */
let written: { readonly fingerprint: string; readonly mtimeMs: number } | null = null;

/** Set while a push is running, so a slow server never stacks one tick's push on the
 *  next one's. The next tick after it finishes carries whatever changed meanwhile. */
let pushing = false;

/**
 * What a snapshot says, without when it was written - the part that decides whether a
 * server needs it again. `at` changes every tick; nothing else does unless a ban,
 * a feed or an account actually moved.
 */
export function intelFingerprint(snapshot: object): string {
    // `undefined` is left out by JSON, which is the whole of dropping it.
    return createHash("sha256")
        .update(JSON.stringify({ ...snapshot, at: undefined }))
        .digest("hex");
}

/** The servers that run a guard of their own: the ones serving domains themselves. */
export function serversWithGuards(): Promise<{ id: string; ownerId: string }[]> {
    return prisma.host.findMany({
        where: {
            deployTargets: {
                some: {
                    kind: { not: "local" },
                    applications: {
                        some: {
                            binnedAt: null,
                            domains: { some: { enabled: true, servedBy: { not: "polaris" } } }
                        }
                    }
                }
            }
        },
        select: { id: true, ownerId: true }
    });
}

/** The way to one of those servers' edge. */
export async function edgeOf(host: { readonly id: string; readonly ownerId: string }) {
    const [{ RemoteRouter }, { getHostConnection }] = await Promise.all([
        import("@/lib/deploy/router-remote"),
        import("@/lib/host-service")
    ]);
    const connection = await getHostConnection(host.id, host.ownerId);
    return new RemoteRouter({
        address: connection.address,
        port: connection.port,
        username: connection.username,
        auth: connection.auth,
        hostKey: connection.hostKey
    });
}

/**
 * Give every other server's guard the same list this machine's reads.
 *
 * What lets a ban, the Tor list and a revoked session hold on a server Polaris is not
 * running on, and keep holding while Polaris is unreachable: the guard there reads it
 * from its own disk. Only servers that serve domains of their own are given it - those
 * are the ones running a guard - and only when it changed.
 */
async function pushIntelToServers(json: string, snapshot: object): Promise<void> {
    if (pushing) return;
    pushing = true;
    try {
        const hosts = await serversWithGuards();
        if (hosts.length === 0) return;
        const fingerprint = intelFingerprint(snapshot);
        for (const host of hosts) {
            if ((await getSetting(pushedIntelKey(host.id))) === fingerprint) continue;
            try {
                await (await edgeOf(host)).pushIntel(json);
                await setSetting(pushedIntelKey(host.id), fingerprint);
            } catch (caught) {
                // That server keeps enforcing the last list it was given, bans with an
                // end time still ending on time; tried again on the next tick.
                console.warn(
                    `polaris: could not hand the firewall's address list to server ${host.id}:`,
                    caught instanceof Error ? caught.message : caught
                );
            }
        }
    } catch (caught) {
        console.error(
            "polaris: handing the firewall's address list to other servers failed:",
            caught instanceof Error ? caught.message : caught
        );
    } finally {
        pushing = false;
    }
}

function parseEntries(json: string): string[] {
    try {
        const parsed: unknown = JSON.parse(json);
        return Array.isArray(parsed)
            ? parsed.filter((entry): entry is string => typeof entry === "string")
            : [];
    } catch {
        return [];
    }
}
