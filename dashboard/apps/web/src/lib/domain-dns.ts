/**
 * Proof that the DNS the guided setup asked for actually exists, and - when the
 * operator has connected a Cloudflare API token - the ability to create it for them.
 *
 * The check resolves both names a zone needs, because the half-done setup goes wrong
 * in either direction: a random label proves the WILDCARD answers (nothing else could
 * answer for a name nobody ever created), and the zone host itself is checked on its
 * own, since no wildcard covers it and it is exactly what the dashboard URL and share
 * links are built from.
 *
 * Resolving is not the same as being reachable, though: on a home line the record
 * points at the router, which answers DNS for the whole house whether or not 80/443
 * were ever forwarded here. So the hostname is also asked for an HTTP answer - any
 * answer - and the outcome is recorded as a SECOND, separate flag. It has to be
 * separate, because the request leaves this box: plenty of routers will not send it
 * back to their own public address, and a domain that works perfectly from the
 * internet would look dead from the inside. Correct DNS is therefore what lets
 * Polaris mint hostnames; an answer on the wire is what lets it hand links to other
 * people and stand the fallback tunnel down.
 */

import { ownInstanceTag } from "@/lib/dns/instance-tag";
import { prisma } from "@polaris/db";
import { isPublicIpv4 } from "@polaris/core";
import { isIP } from "node:net";
import { resolve4 } from "node:dns/promises";
import { randomLabel } from "@polaris/deploy";
import { installedGames } from "./apps/game-zones";
import { setDomainConfig } from "./domain-service";
import { getLocalEnvironment } from "./network-service";
import { backupRecordsTarget, backupTunnelHosts } from "./backup-access";
import { borrowRelayName } from "./backup-access/borrowed-names";
import { acceptedAddresses, expectedPublicAddress, publishableAddress } from "./serving-address";
import { reportRouterAdvice, type RouterAdvice } from "./network-advice";
import { loadCloudflareToken } from "./integrations/cloudflare-account-service";
import { authoritativeA, propagationLeft } from "./dns/authoritative";
import {
    findDnsRecords,
    pruneDnsRecords,
    resolveZoneForHostname,
    upsertARecord
} from "./integrations/cloudflare-api";
import {
    gameZoneRecords,
    getDashboardZoneIntent,
    getDomainZones,
    polarisZoneHost,
    setDashboardZoneIntent,
    setZoneDnsVerified,
    setZoneReachable,
    zoneRecords
} from "./domain-zones";

export interface ZoneDnsCheck {
    /** The zone's own hostname (`plr.example.com`). */
    host: string;
    /** The wildcard record the zone needs. */
    wildcard: string;
    /** What a name inside the zone resolves to today. */
    addresses: string[];

    /** True when both of the zone's names resolve to this server. */
    ok: boolean;
    /** True when something answered on the hostname from here (see the probe). */
    reachable: boolean;
    /** Seconds until resolvers drop the old address, when the zone's own nameservers
     *  already answer this server and only cached copies still name another. */
    propagating?: number | null;
    detail: string;
}

/**
 * The same for a game's wildcard, which is checked apart from the zones for one
 * reason: it must never decide whether the layout counts as verified. `zoneDnsVerified`
 * gates deploy hostname minting, so folding an uncreated `*.mc` into it would stop a
 * working instance minting deploy hostnames the moment somebody installed a game.
 */
export interface GameZoneDnsCheck {
    /** The game whose servers take names here, so a row can say what it is for. */
    game: string;
    /** The one record it needs. There is no zone host to check: nothing serves
     *  `mc.example.com` itself, only the names under it. */
    wildcard: string;
    addresses: string[];
    ok: boolean;
    /** As on a zone: seconds left while only cached answers still name another address. */
    propagating?: number | null;
    detail: string;
}

export interface ZoneDnsReport {
    /** The address the records should point at, when one is known. */
    expectedIp: string | null;
    zones: ZoneDnsCheck[];
    /** One per installed game, reported but never counted towards `verified`. */
    gameZones: GameZoneDnsCheck[];
    /** What is left to do outside Polaris - a router forward, a firewall rule - for
     *  the domain to work. Null when there is no Polaris zone to diagnose. */
    router: RouterAdvice | null;
}

/** Resolve one name, returning an empty list rather than throwing on NXDOMAIN. */
async function resolveOrEmpty(hostname: string): Promise<string[]> {
    try {
        return await resolve4(hostname);
    } catch {
        return [];
    }
}

/** The sentence for a name the public resolvers still answer with an old address. */
function staleDetail(
    addresses: readonly string[],
    expectedIp: string | null,
    left: number | null
): string {
    if (expectedIp && left !== null) {
        return `Updated: the domain's nameservers already answer ${expectedIp}. Resolvers that cached ${addresses.filter((address) => address !== expectedIp).join(", ")} drop it within ${left} seconds.`;
    }
    return `Resolves to ${addresses.join(", ")}, but this server is at ${expectedIp}.`;
}

/** Check both names a zone needs - its wildcard and its own host - against this
 *  server's public IP, and whether the hostname actually serves Polaris. */
export async function checkZoneDns(options: { fresh?: boolean } = {}): Promise<ZoneDnsReport> {
    // Somebody pressing Check DNS has usually just changed something, and half of
    // what this compares against is this server's own public address - which is
    // remembered for six hours. An operator who corrected their records by hand
    // after the ISP moved them was told, for the rest of those six hours, that the
    // records they had just fixed were wrong. So an explicit check re-detects; the
    // ones that run as a side effect of something else keep the cheap answer.
    const [config, expectedIp] = await Promise.all([
        getDomainZones(),
        expectedPublicAddress(options.fresh === true)
    ]);
    const records = zoneRecords(config);
    const gameZones = await checkGameZoneDns(config, expectedIp);
    const zones = await Promise.all(
        records.map(async (record) => {
            const wildcardProbe = `${randomLabel(3)}.${record.host}`;
            const [wildcardAddresses, hostAddresses] = await Promise.all([
                resolveOrEmpty(wildcardProbe),
                resolveOrEmpty(record.host)
            ]);
            const missing = [
                wildcardAddresses.length === 0 ? record.wildcard : null,
                hostAddresses.length === 0 ? record.host : null
            ].filter((name): name is string => name !== null);
            const addresses = [...new Set([...wildcardAddresses, ...hostAddresses])];
            if (missing.length > 0) {
                return {
                    host: record.host,
                    wildcard: record.wildcard,
                    addresses,
                    ok: false,
                    reachable: false,
                    detail: `No DNS answer for ${missing.join(" or ")} yet. Records can take a few minutes to propagate.`
                };
            }
            // Without a known public IP the records cannot be compared, only confirmed
            // to exist - which is still the useful half of the answer.
            const elsewhere = expectedIp
                ? [...wildcardAddresses, ...hostAddresses].filter(
                      (address) => address !== expectedIp
                  )
                : [];
            if (elsewhere.length > 0) {
                const left = expectedIp
                    ? propagationLeft(
                          await Promise.all([
                              authoritativeA(record.host),
                              authoritativeA(wildcardProbe)
                          ]),
                          expectedIp
                      )
                    : null;
                // The verdict is the zone's own: when its nameservers already answer
                // this server, the record is right and only cached copies lag behind,
                // which is a note with a countdown and not a failure.
                return {
                    host: record.host,
                    wildcard: record.wildcard,
                    addresses,
                    ok: left !== null,
                    reachable: left !== null ? await answersHere(record.host) : false,
                    propagating: left,
                    detail: staleDetail(addresses, expectedIp, left)
                };
            }
            // DNS pointing here is not the same as traffic arriving here: on a home
            // line it is the router that answers, and nothing so far says 80/443 reach
            // this box. Asked separately, and never used to fail the zone - the probe
            // leaves this machine, and a router that does not loop a request back to
            // its own WAN address would make a perfectly working domain look dead.
            const reachable = await answersHere(record.host);
            return {
                host: record.host,
                wildcard: record.wildcard,
                addresses,
                ok: true,
                reachable,
                detail: reachable
                    ? `Resolves to ${addresses.join(", ")} and answers here.`
                    : `Resolves to ${addresses.join(", ")}. Nothing answered on it from this side - fine if your router does not route its own public address back inward, otherwise check that ports 80 and 443 reach this server.`
            };
        })
    );
    // "Verified" has to mean "seen resolving HERE", so it is only recorded when the
    // server's own address is known to compare against: without it, a wildcard
    // pointing at a completely different machine would look like proof.
    if (expectedIp) {
        const verified = zones.length > 0 && zones.every((zone) => zone.ok);
        await setZoneDnsVerified(verified);
        // Handing a link to someone else asks for more than correct DNS, so the two
        // are recorded apart: this one is what moves the dashboard's URL and stands
        // the fallback tunnel down.
        const reachable = verified && zones.every((zone) => zone.reachable);
        await setZoneReachable(reachable);
        if (reachable) await applyDashboardZone();
    }
    // Only diagnose the router once the records themselves are right. Before that the
    // name resolves nowhere, so nothing could answer on it - and the operator would be
    // sent to their router over what is actually a missing DNS record.
    const resolves = zones.length > 0 && zones.every((zone) => zone.ok);
    return { expectedIp, zones, gameZones, router: resolves ? await checkRouter() : null };
}

/**
 * Resolve each installed game's wildcard. Reported, never recorded: nothing here
 * touches `setZoneDnsVerified`, so an instance that installs a game keeps minting
 * deploy hostnames exactly as it did before the record was ever asked for.
 *
 * Best effort - a game whose wildcard cannot be looked up must not fail the check the
 * operator actually pressed the button for.
 */
async function checkGameZoneDns(
    config: Awaited<ReturnType<typeof getDomainZones>>,
    expectedIp: string | null
): Promise<GameZoneDnsCheck[]> {
    if (!config.baseDomain) return [];
    const games = await installedGames().catch(() => []);
    const records = gameZoneRecords(config, games);
    return Promise.all(
        records.map(async (record) => {
            // A random label is the whole test: nothing but the wildcard could answer
            // for a name that was never created.
            const probe = `${randomLabel(3)}.${record.label}.${config.baseDomain}`;
            const addresses = await resolveOrEmpty(probe);
            if (addresses.length === 0) {
                return {
                    game: record.game,
                    wildcard: record.wildcard,
                    addresses,
                    ok: false,
                    detail: `No DNS answer yet. Without it every ${record.game} server needs a DNS record of its own.`
                };
            }
            const elsewhere = expectedIp
                ? addresses.filter((address) => address !== expectedIp)
                : [];
            if (elsewhere.length > 0) {
                const left = expectedIp
                    ? propagationLeft([await authoritativeA(probe)], expectedIp)
                    : null;
                return {
                    game: record.game,
                    wildcard: record.wildcard,
                    addresses,
                    ok: left !== null,
                    propagating: left,
                    detail: staleDetail(addresses, expectedIp, left)
                };
            }
            return {
                game: record.game,
                wildcard: record.wildcard,
                addresses,
                ok: true,
                detail: `Resolves to ${addresses.join(", ")}, so ${record.game} servers need no DNS record each.`
            };
        })
    );
}

/**
 * Diagnose what is still in the way of the domain, on the one hostname the dashboard
 * itself serves - so the probe can ask who answered instead of settling for the fact
 * that somebody did.
 *
 * Best-effort: this is advice, and a failure here must not fail the DNS check the
 * operator actually pressed the button for.
 */
async function checkRouter(): Promise<RouterAdvice | null> {
    try {
        const host = await polarisZoneHost();
        if (!host) return null;
        // A carrier NAT detected now outranks an answer given on another line.
        const { acting } = await getLocalEnvironment();
        return await reportRouterAdvice(acting, host);
    } catch {
        return null;
    }
}

/**
 * Whether an HTTP request to the hostname is answered at all. Any status counts,
 * including the edge's own 404: a zone host is not a site Polaris serves - deployed
 * services live *under* it - so demanding a particular response would be demanding
 * something that by design does not exist. What is being established is that packets
 * for that name arrive at this box's port 80, which a refused connection or a timeout
 * rules out and any answer confirms.
 *
 * Plain HTTP on purpose: the certificate for the name cannot exist until the name
 * works, so requiring HTTPS would fail for the very setup this confirms.
 */
async function answersHere(hostname: string): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
        await fetch(`http://${hostname}/`, {
            cache: "no-store",
            redirect: "manual",
            signal: controller.signal
        });
        return true;
    } catch {
        return false;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Move the dashboard onto the Polaris zone, once the setup asked for it and the zone
 * has just been proven to resolve here. Every URL Polaris hands out is built from the
 * app domain, so writing it the moment the wizard is saved points invites, notification
 * links and the dashboard's own link at a name that does not exist until the operator
 * creates the records - this is the same gate `sharingBaseUrl` applies. One-shot: the
 * intention is cleared once carried out, and re-stated by the next guided setup.
 */
async function applyDashboardZone(): Promise<void> {
    if (!(await getDashboardZoneIntent())) return;
    const host = await polarisZoneHost();
    // The layout may no longer have a Polaris zone (the operator can remove it), and a
    // standing intention that can never be carried out would sit there forever, silently
    // doing nothing on every future check. Drop it instead - the wizard only offers the
    // choice while such a zone exists.
    if (!host) {
        await setDashboardZoneIntent(false);
        return;
    }
    await setDomainConfig({ appDomain: host });
    await setDashboardZoneIntent(false);
}

/** A backup tunnel holds the records and the line takes no visitors, so a new record
 *  has no address to name. */
export class NoPublishableAddressError extends Error {
    constructor() {
        super("No address takes visitors while the backup tunnel serves this domain");
    }
}

export interface ZoneDnsProvisionResult {
    created: string[];
    /** Records that already existed and were repointed at this server. */
    replaced: string[];
    /** Names that already pointed here, so nothing had to be done. */
    unchanged: string[];
    /** Records pointing somewhere else, left untouched until the operator confirms. */
    conflicts: Array<{ name: string; content: string }>;
    failed: Array<{ name: string; detail: string }>;
}

/**
 * Every name the guided setup asks for and the Cloudflare button writes: each zone's
 * host and wildcard, then each installed game's wildcard. The address follower owns
 * exactly these and nothing else in the zone.
 */
export async function ownedZoneNames(
    config: Awaited<ReturnType<typeof getDomainZones>>
): Promise<string[]> {
    const games = await installedGames().catch(() => []);
    return [
        ...zoneRecords(config).flatMap((record) => [record.host, record.wildcard]),
        ...gameZoneRecords(config, games).map((record) => record.wildcard)
    ];
}

/**
 * Create the zone and wildcard A records through the connected Cloudflare account,
 * so an operator whose domain is already on Cloudflare never opens its dashboard.
 * Idempotent: a record that already points here is left as it is. Throws when there
 * is no token, no domain, or no detectable public IP - each with what to do about it.
 *
 * A record that points somewhere else is never touched without `overwrite`: a zone
 * with an empty label puts the operator's apex (`example.com`) on this list, and
 * repointing that would take their existing website offline. They are reported back
 * so the caller can name them and ask.
 *
 * Each installed game's wildcard is created here as well. It is the same kind of
 * record and the same button should produce it: without it every game server writes a
 * record of its own, which is what fills a zone up.
 */
export async function provisionZoneDns(
    options: { overwrite?: boolean } = {}
): Promise<ZoneDnsProvisionResult> {
    const [config, token, ip] = await Promise.all([
        getDomainZones(),
        loadCloudflareToken(),
        publishableAddress()
    ]);
    if (!config.baseDomain) throw new Error("Set a base domain first");
    if (!token) throw new Error("Connect a Cloudflare API token under Integrations first");
    if (!ip && (await backupRecordsTarget())?.kind === "tunnel")
        throw new NoPublishableAddressError();
    if (!ip)
        throw new Error(
            "Polaris could not detect this server's public IP, so it does not know what to point DNS at"
        );

    const zone = await resolveZoneForHostname(token, config.baseDomain);
    const result: ZoneDnsProvisionResult = {
        created: [],
        replaced: [],
        unchanged: [],
        conflicts: [],
        failed: []
    };
    const names = await ownedZoneNames(config);
    // Sequential on purpose: Cloudflare rate-limits per account, and a handful of
    // records is not worth risking a 429 that leaves the layout half-created.
    for (const name of names) {
        try {
            const existing = await findDnsRecords(token, zone.id, "A", name);
            // Every address the name answers with has to be this server: one stray
            // record left in place keeps the name round-robining onto a machine
            // that does not serve the app.
            const elsewhere = existing.filter((entry) => entry.content !== ip);
            if (existing.length > 0 && elsewhere.length === 0) {
                result.unchanged.push(name);
                continue;
            }
            if (elsewhere.length > 0 && !options.overwrite) {
                result.conflicts.push({
                    name,
                    content: elsewhere.map((entry) => entry.content).join(", ")
                });
                continue;
            }
            await borrowRelayName(zone.id, name, ip);
            const recordId = await upsertARecord(token, zone.id, name, ip, (await ownInstanceTag()) ?? undefined);
            await pruneDnsRecords(token, zone.id, recordId, existing);
            (existing.length > 0 ? result.replaced : result.created).push(name);
        } catch (caught) {
            result.failed.push({
                name,
                detail: caught instanceof Error ? caught.message : "Cloudflare rejected the record"
            });
        }
    }
    return result;
}

/** What became of the DNS for one custom hostname, so the caller can say whether
 *  anything is still left to do by hand. */
export interface HostnameDnsResult {
    /**
     * `created` - a record now points the name at this server.
     * `unchanged` - it already resolved here, or its record already pointed here.
     * `conflict` - a record exists and answers elsewhere; it was left alone.
     * `manual` - nothing was written, and `detail` says why.
     */
    status: "created" | "unchanged" | "conflict" | "manual";
    /** The address the name should answer with, when this server knows its own. */
    ip: string | null;
    /** Where the existing record points, for `conflict`. */
    content?: string;
    /** Why nothing was written, for `manual`. */
    detail?: string;
    /** Nothing was written because no address takes visitors right now: a backup
     *  tunnel holds the records and the line is behind a carrier. */
    noWayIn?: boolean;
    /** The record written, for `created`, so whoever asked for it can remove exactly
     *  that record when the name is no longer needed. */
    recordId?: string;
    /** The zone that record is in, for `created`. */
    zoneId?: string;
}

/** What a served-by-its-own-server domain sits on, as the decision below reads it. */
export interface DnsTargetFacts {
    /** The service runs on another machine rather than this one. */
    readonly remote: boolean;
    /** "server" (that machine's own edge answers) or "polaris" (this one forwards). */
    readonly servedBy: string;
    /** The other machine's public IPv4 addresses, resolved from its SSH address. */
    readonly serverAddresses: readonly string[];
}

/**
 * Which address a custom domain's record must name.
 *
 * The machine whose edge actually answers for it - and for a service on another
 * server that is that server, never this one. Pointing such a name at Polaris would
 * be wrong twice over: this edge does not route a name another server serves (so it
 * would simply 404), and if it did, every request would depend on the control plane
 * being up. Null means that server has no public address Polaris can see, and the
 * record is left for the operator rather than guessed - a guess here is a domain
 * pointed at the wrong building.
 */
export function dnsAddressFor(facts: DnsTargetFacts, controlPlane: string | null): string | null {
    if (!facts.remote || facts.servedBy === "polaris") return controlPlane;
    return facts.serverAddresses.find(isPublicIpv4) ?? null;
}

/** The address a hostname's record should name, and which server that is when it is
 *  not this one. One indexed lookup; a name with no domain row is this server's. */
async function dnsTargetFor(hostname: string): Promise<{ ip: string | null; server?: string }> {
    const domain = await prisma.domain
        .findUnique({
            where: { hostname },
            select: {
                servedBy: true,
                application: {
                    select: {
                        target: {
                            select: { kind: true, host: { select: { name: true, address: true } } }
                        }
                    }
                }
            }
        })
        .catch(() => null);
    if (!domain) return { ip: await publishableAddress() };
    return serviceDnsTarget(domain.application.target, domain.servedBy);
}

/**
 * The address a hostname's record should name when it is served by a service on this
 * target - this server's own for one that runs here or is fronted by Polaris, the
 * other server's public one otherwise - and that server's name when it is not this
 * one. Also what a DNS cutover points a moving hostname at.
 */
export async function serviceDnsTarget(
    target: { kind: string; host: { name: string; address: string } | null },
    servedBy: string
): Promise<{ ip: string | null; server?: string }> {
    const host = target.kind !== "local" ? target.host : null;
    if (!host || servedBy === "polaris") return { ip: await publishableAddress() };
    const address = host.address.trim();
    // An address is used as it is; a name is looked up, the way a visitor would.
    const addresses = isIP(address) !== 0 ? [address] : await resolveOrEmpty(address);
    return {
        ip: dnsAddressFor({ remote: true, servedBy, serverAddresses: addresses }, null),
        server: host.name
    };
}

/** A name a flipped tunnel already answers for: one of its own, or one label under its
 *  wildcard, as far as the zone's certificate reaches, and that DNS leads off the line.
 *  A zone added during a flip is on the tunnel's list with no record pointing at it,
 *  and a zone the flip did not move still names the line nobody can enter by. */
async function tunnelServes(name: string): Promise<boolean> {
    const held = (await backupTunnelHosts()).some((entry) => {
        const host = entry.toLowerCase();
        if (host === name) return true;
        if (!host.startsWith("*.") || !name.endsWith(host.slice(1))) return false;
        return /^[^.]+$/.test(name.slice(0, -(host.length - 1)));
    });
    if (!held) return false;
    const [answers, line] = await Promise.all([
        resolveOrEmpty(name),
        acceptedAddresses().catch((): string[] => [])
    ]);
    return answers.some((address) => !line.includes(address));
}

/**
 * Point one hostname at the server that serves it through the connected Cloudflare account, so a
 * custom domain needs no visit to a DNS panel. This is what lets a service take any
 * name at all - one directly on the operator's own domain as readily as one on a
 * different domain entirely - without the wildcard record a deploy zone relies on.
 *
 * A record pointing somewhere else is never overwritten: the name may be a live site,
 * and repointing it would take it offline. It is reported back instead. Nothing here
 * throws - the domain is added either way, and DNS that is not there yet only delays
 * the certificate.
 */
export async function provisionHostnameDns(
    hostname: string,
    serving?: { kind: string; host: { name: string; address: string } | null }
): Promise<HostnameDnsResult> {
    const name = hostname.trim().toLowerCase();
    // A name with no domain row of its own (a game server's) says which machine
    // serves it through `serving`, so it points at that machine rather than at this
    // one - the wildcard already answers for every name served here.
    const [token, target] = await Promise.all([
        loadCloudflareToken(),
        serving ? serviceDnsTarget(serving, "server") : dnsTargetFor(name)
    ]);
    const ip = target.ip;
    if (!ip) {
        if (!target.server && (await backupRecordsTarget())?.kind === "tunnel") {
            if (await tunnelServes(name)) return { status: "unchanged", ip: null };
            return { status: "manual", ip: null, noWayIn: true };
        }
        return {
            status: "manual",
            ip: null,
            detail: target.server
                ? `${target.server} has no public IPv4 address Polaris can see, so point this name at the address that reaches it yourself - never at Polaris, which would put Polaris in front of every request.`
                : "Polaris could not detect this server's public IP, so it does not know what to point DNS at."
        };
    }
    // Asked of DNS before Cloudflare: a name a wildcard already covers needs no record
    // of its own, and one lookup is cheaper than a round trip to the API.
    const here = new Set(
        target.server ? [ip] : [ip, ...(await acceptedAddresses().catch(() => []))]
    );
    if ((await resolveOrEmpty(name)).some((address) => here.has(address)))
        return { status: "unchanged", ip };
    if (!token) {
        return {
            status: "manual",
            ip,
            detail: "No Cloudflare API token is connected, so Polaris cannot write the record for you."
        };
    }
    try {
        const zone = await resolveZoneForHostname(token, name);
        const existing = await findDnsRecords(token, zone.id, "A", name);
        const elsewhere = existing.filter((entry) => !here.has(entry.content));
        if (existing.length > 0 && elsewhere.length === 0) return { status: "unchanged", ip };
        if (elsewhere.length > 0) {
            return {
                status: "conflict",
                ip,
                content: elsewhere.map((entry) => entry.content).join(", ")
            };
        }
        await borrowRelayName(zone.id, name, ip);
        const recordId = await upsertARecord(token, zone.id, name, ip, (await ownInstanceTag()) ?? undefined);
        await pruneDnsRecords(token, zone.id, recordId, existing);
        return { status: "created", ip, recordId, zoneId: zone.id };
    } catch (caught) {
        return {
            status: "manual",
            ip,
            detail: caught instanceof Error ? caught.message : "Cloudflare rejected the record."
        };
    }
}
