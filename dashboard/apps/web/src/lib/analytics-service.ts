/**
 * Recording and reading visits.
 *
 * A *site* is the thing being measured: one deployed service, or Polaris itself. It
 * is created the first time anything is recorded for it or the first time anyone
 * looks, so an operator never has to set one up before the numbers appear - which is
 * the whole point of folding the edge log in.
 *
 * Two sources write here. The edge's access log covers every deployed service with
 * no script and no configuration; the tracker adds what a log cannot see - how long
 * a visit lasted, the screen it was read on, the country, and custom events. Both go
 * through `recordVisit` so they cannot drift into counting differently.
 */

import { recordRejection } from "@/lib/analytics-rejections";
import { prisma } from "@polaris/db";
import { quotasFor } from "@polaris/auth";
import { LimitReached, withRoom, type LimitDb } from "@/lib/limits/room";
import type { WebVitalsInput } from "@polaris/core";
import { forgetSubject } from "@/lib/access/forget";
import { sessionWhere } from "@/lib/analytics-reports";
import { randomBytes } from "node:crypto";
import { countryOf } from "@/lib/ip-location";
import { emailFromTraits, resolveVisitor } from "@/lib/analytics-visitors";
import { pathGrouping, readTrackerOptions } from "@/lib/analytics-tracker-options";
import { trackerCountedLoad } from "@/lib/analytics-page-load";
import { forgetOwnTracker } from "@/lib/analytics-own-tracker";
import { visitorKeyFor } from "@/lib/analytics-visitor-key";
import { getSetting, setSetting } from "@/lib/setting-store";
import {
    ANALYTICS_DEFAULTS,
    analyticsSettingsSchema,
    groupVisitPath,
    activeSeconds,
    parseLanguage,
    parseVisitAgent,
    parseVisitSource,
    storedVisitIp,
    reportVisits,
    resolveCountry,
    visitDay,
    visitSessionId,
    analyticsSiteSettingsSchema,
    visitIpIgnored,
    visitPathMatches,
    type AnalyticsSettings,
    type AnalyticsSiteSettings,
    type VisitFilter,
    type VisitDimension,
    type VisitEventRow,
    type VisitRange,
    type VisitReport,
    type VisitRow,
    type VisitSessionRow,
    VISIT_RANGE_SPEC
} from "@polaris/core";

const SETTINGS_KEY = "analytics";
const SALT_KEY = "analytics.salt";

/** How long after its last beat a visit is considered over. Umami's number, and it
 *  matches what people mean by "one sitting". */
export const SESSION_IDLE_MS = 30 * 60 * 1000;

/**
 * `external` is a site that is not served from here at all - somebody's blog on
 * another host, measured with the tracker alone. Its scope id is
 * `<creator's user id>:<random>`, which is what makes the creator its owner
 * without a column of its own (see `externalSiteOwner`).
 */
export type AnalyticsScopeType = "polaris" | "application" | "external";

export interface AnalyticsSiteView {
    readonly id: string;
    readonly scopeType: AnalyticsScopeType;
    readonly scopeId: string;
    readonly name: string;
    readonly hostnames: readonly string[];
    readonly publicKey: string;
    readonly trackerEnabled: boolean;
    /** What this site never records. */
    readonly rules: AnalyticsSiteSettings;
}

// --- settings ---------------------------------------------------------------

export async function getAnalyticsSettings(): Promise<AnalyticsSettings> {
    const raw = await getSetting(SETTINGS_KEY);
    if (!raw) return ANALYTICS_DEFAULTS;
    const parsed = analyticsSettingsSchema.safeParse(safeJson(raw));
    return parsed.success ? parsed.data : ANALYTICS_DEFAULTS;
}

export async function setAnalyticsSettings(settings: AnalyticsSettings): Promise<void> {
    await setSetting(SETTINGS_KEY, JSON.stringify(analyticsSettingsSchema.parse(settings)));
}

/**
 * The salt that turns an address into today's session id.
 *
 * Rotated once a day and never exposed. Rotating is what makes the hash a session
 * rather than an identity: yesterday's ids cannot be recomputed, so there is nothing
 * to join across days even for whoever holds the database.
 */
export async function dailySalt(now: number): Promise<string> {
    const day = visitDay(now);
    const raw = await getSetting(SALT_KEY);
    const saved = safeJson(raw) as { day?: number; salt?: string } | null;
    if (saved && saved.day === day && typeof saved.salt === "string") return saved.salt;
    const salt = randomBytes(32).toString("hex");
    await setSetting(SALT_KEY, JSON.stringify({ day, salt }));
    return salt;
}

// --- sites ------------------------------------------------------------------

/** The site for a scope, created on first use. */
export async function ensureAnalyticsSite(
    scopeType: AnalyticsScopeType,
    scopeId: string,
    name: string,
    hostnames: readonly string[] = []
): Promise<AnalyticsSiteView> {
    const existing = await prisma.analyticsSite.findUnique({
        where: { scopeType_scopeId: { scopeType, scopeId } }
    });
    if (existing) {
        // The name and the domains are facts about the service, not about analytics -
        // so they follow a rename or a new domain instead of freezing at whatever they
        // were when the first visit happened.
        const hosts = JSON.stringify([...hostnames].sort());
        if (existing.name !== name || existing.hostnames !== hosts) {
            const updated = await prisma.analyticsSite.update({
                where: { id: existing.id },
                data: { name, hostnames: hosts }
            });
            return toSiteView(updated);
        }
        return toSiteView(existing);
    }
    const created = await prisma.analyticsSite.create({
        data: {
            scopeType,
            scopeId,
            name,
            hostnames: JSON.stringify([...hostnames].sort()),
            publicKey: randomBytes(16).toString("hex")
        }
    });
    return toSiteView(created);
}

export async function getAnalyticsSiteByKey(publicKey: string): Promise<AnalyticsSiteView | null> {
    const site = await prisma.analyticsSite.findUnique({ where: { publicKey } });
    return site ? toSiteView(site) : null;
}

/** What a site ignores, read on every recorded visit and so held briefly. */
const rulesCache = new Map<string, { at: number; rules: AnalyticsSiteSettings }>();
const RULES_TTL_MS = 30_000;

async function siteRules(siteId: string): Promise<AnalyticsSiteSettings> {
    const cached = rulesCache.get(siteId);
    if (cached && Date.now() - cached.at < RULES_TTL_MS) return cached.rules;
    const site = await prisma.analyticsSite.findUnique({
        where: { id: siteId },
        select: { excludedPaths: true, ignoredIps: true }
    });
    const rules = readRules(site);
    if (rulesCache.size > 5000) rulesCache.clear();
    rulesCache.set(siteId, { at: Date.now(), rules });
    return rules;
}

function readRules(
    site: { excludedPaths: string; ignoredIps: string } | null
): AnalyticsSiteSettings {
    const parsed = analyticsSiteSettingsSchema.safeParse({
        excludedPaths: safeJson(site?.excludedPaths ?? "[]"),
        ignoredIps: safeJson(site?.ignoredIps ?? "[]")
    });
    return parsed.success ? parsed.data : { excludedPaths: [], ignoredIps: [] };
}

export async function setSiteRules(siteId: string, rules: AnalyticsSiteSettings): Promise<void> {
    await prisma.analyticsSite.update({
        where: { id: siteId },
        data: {
            excludedPaths: JSON.stringify(rules.excludedPaths),
            ignoredIps: JSON.stringify(rules.ignoredIps)
        }
    });
    rulesCache.delete(siteId);
}

export async function setTrackerEnabled(siteId: string, enabled: boolean): Promise<void> {
    const site = enabled
        ? await prisma.analyticsSite.findUnique({
              where: { id: siteId },
              select: { scopeType: true, scopeId: true, trackerEnabled: true }
          })
        : null;
    const owner =
        site?.scopeType === "external" && !site.trackerEnabled
            ? externalSiteOwner(site.scopeId)
            : null;
    const write = async (db: Pick<typeof prisma, "analyticsSite">) => {
        await db.analyticsSite.update({ where: { id: siteId }, data: { trackerEnabled: enabled } });
    };
    // Only switching on a site somebody added takes one of their active places.
    if (owner)
        await withRoom(
            owner,
            [{ limit: "analytics.activeSites", used: (db) => activeSites(db, owner) }],
            write
        );
    else await write(prisma);
    forgetOwnTracker();
}

/** Issue a new key. The old one stops working immediately; recorded history is
 *  untouched, because it hangs off the site rather than off the key. */
export async function rotateTrackerKey(siteId: string): Promise<string> {
    const publicKey = randomBytes(16).toString("hex");
    await prisma.analyticsSite.update({ where: { id: siteId }, data: { publicKey } });
    forgetOwnTracker();
    return publicKey;
}

function toSiteView(site: {
    id: string;
    scopeType: string;
    scopeId: string;
    name: string;
    hostnames: string;
    publicKey: string;
    trackerEnabled: boolean;
    excludedPaths?: string;
    ignoredIps?: string;
}): AnalyticsSiteView {
    const hostnames = safeJson(site.hostnames);
    return {
        id: site.id,
        scopeType:
            site.scopeType === "polaris"
                ? "polaris"
                : site.scopeType === "external"
                  ? "external"
                  : "application",
        scopeId: site.scopeId,
        name: site.name,
        hostnames: Array.isArray(hostnames)
            ? hostnames.filter((entry): entry is string => typeof entry === "string")
            : [],
        publicKey: site.publicKey,
        trackerEnabled: site.trackerEnabled,
        rules: readRules({
            excludedPaths: site.excludedPaths ?? "[]",
            ignoredIps: site.ignoredIps ?? "[]"
        })
    };
}

// --- sites that are not served here -------------------------------------------

/** The account an external site's scope id names as its owner, or null. */
export function externalSiteOwner(scopeId: string): string | null {
    const match = /^([0-9a-f-]{36}):[0-9a-f]{12}$/i.exec(scopeId);
    return match ? match[1]!.toLowerCase() : null;
}

/** The sites an account added. */
export function heldSites(db: Pick<LimitDb, "analyticsSite">, ownerId: string): Promise<number> {
    return db.analyticsSite.count({
        where: { scopeType: "external", scopeId: { startsWith: `${ownerId}:` } }
    });
}

/** The sites an account added and has switched on. */
export function activeSites(db: Pick<LimitDb, "analyticsSite">, ownerId: string): Promise<number> {
    return db.analyticsSite.count({
        where: { scopeType: "external", scopeId: { startsWith: `${ownerId}:` }, trackerEnabled: true }
    });
}

/** How many external sites one account may hold. A backstop, not a plan limit. */
export const EXTERNAL_SITE_CAP = 200;

/**
 * A site somebody runs elsewhere. Created with the tracker already accepting
 * beats, since the tracker is the only way such a site is ever measured - a
 * switch that has to be found and turned on before the first visit counts is
 * exactly the step a guided setup exists to remove.
 *
 * The hostname is kept for the screen and for telling the site's own links from
 * referrals; it is never matched against the edge log, which only ever routes
 * domains attached to a deployed service.
 */
export async function createExternalSite(
    ownerId: string,
    name: string,
    hostname: string
): Promise<
    { site: AnalyticsSiteView } | { refused: "tooMany" } | { refused: "taken"; name: string }
> {
    const quotas = await quotasFor(ownerId);
    return prisma.$transaction(async (tx) => {
        await lockOwnerSites(tx, ownerId);
        const held = await heldSites(tx, ownerId);
        if (held >= EXTERNAL_SITE_CAP) return { refused: "tooMany" as const };
        const allowed = quotas.get("analytics.sites");
        if (allowed !== undefined && held >= allowed)
            throw new LimitReached("analytics.sites", allowed);
        const taken = await externalSiteWithHost(ownerId, hostname, undefined, tx);
        if (taken !== null) return { refused: "taken" as const, name: taken };
        const created = await tx.analyticsSite.create({
            data: {
                scopeType: "external",
                scopeId: `${ownerId}:${randomBytes(6).toString("hex")}`,
                name,
                hostnames: JSON.stringify(hostname ? [hostname] : []),
                publicKey: randomBytes(16).toString("hex"),
                // Added paused when every active place is taken: the site is
                // theirs to hold, and to switch on once one is free.
                trackerEnabled:
                    !quotas.has("analytics.activeSites") ||
                    (await activeSites(tx, ownerId)) < quotas.get("analytics.activeSites")!
            }
        });
        return { site: toSiteView(created) };
    });
}

/** What reads and writes an owner's external sites: the client, or a transaction on it. */
type SitesDb = Pick<typeof prisma, "analyticsSite">;

/**
 * Makes one owner's adds and address changes take turns, for the rest of the
 * transaction: hostnames sit in a JSON list no unique index can guard, so two
 * sent at once would otherwise both pass the check and both be written.
 */
async function lockOwnerSites(
    tx: Pick<typeof prisma, "$executeRaw">,
    ownerId: string
): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`polaris.analytics.external-site:${ownerId}`}))`;
}

/** The hostnames an external site measures, from its stored JSON list. */
function storedHosts(raw: string): string[] {
    let hosts: unknown;
    try {
        hosts = JSON.parse(raw);
    } catch {
        return [];
    }
    return Array.isArray(hosts)
        ? hosts
              .filter((one): one is string => typeof one === "string")
              .map((one) => one.toLowerCase())
        : [];
}

/**
 * The owner's external sites with the hostnames each measures. Hostnames sit in a
 * JSON list, so no index can refuse a second one; the owner's sites are capped
 * (`EXTERNAL_SITE_CAP`), so reading them all is bounded.
 */
export async function ownedExternalHosts(
    ownerId: string,
    db: SitesDb = prisma
): Promise<{ scopeId: string; name: string; hostnames: string[] }[]> {
    const sites = await db.analyticsSite.findMany({
        where: { scopeType: "external", scopeId: { startsWith: `${ownerId}:` } },
        orderBy: { createdAt: "desc" },
        select: { scopeId: true, name: true, hostnames: true },
        take: EXTERNAL_SITE_CAP
    });
    return sites.map((site) => ({
        scopeId: site.scopeId,
        name: site.name,
        hostnames: storedHosts(site.hostnames)
    }));
}

/**
 * The name of the owner's external site that already measures this hostname, or
 * null. `exceptScopeId` is the site being edited, which may keep its own address.
 */
export async function externalSiteWithHost(
    ownerId: string,
    hostname: string,
    exceptScopeId?: string,
    db: SitesDb = prisma
): Promise<string | null> {
    const wanted = hostname.trim().toLowerCase();
    if (!wanted) return null;
    const sites = await ownedExternalHosts(ownerId, db);
    const taken = sites.find(
        (site) => site.scopeId !== exceptScopeId && site.hostnames.includes(wanted)
    );
    return taken ? taken.name : null;
}

/** An external site by its scope id, or null. Never creates one. */
/**
 * The record Polaris's own numbers live under, or null until somebody first
 * opened them. Polaris itself and a site run elsewhere are shared under their
 * record's id - a grant names a uuid, and neither has a service to name.
 */
export async function polarisSiteRecordId(): Promise<string | null> {
    const row = await prisma.analyticsSite.findUnique({
        where: { scopeType_scopeId: { scopeType: "polaris", scopeId: "" } },
        select: { id: true }
    });
    return row?.id ?? null;
}

/** Whether these held grants include Polaris's own numbers. */
export async function holdsPolarisSite(held: ReadonlySet<string>): Promise<boolean> {
    if (held.size === 0) return false;
    const id = await polarisSiteRecordId();
    return id !== null && held.has(id);
}

/** A site by its record id, for a public link that names it. */
export async function findSiteById(id: string): Promise<AnalyticsSiteView | null> {
    const row = await prisma.analyticsSite.findUnique({ where: { id } });
    return row ? toSiteView(row) : null;
}

export async function findExternalSite(scopeId: string): Promise<AnalyticsSiteView | null> {
    const row = await prisma.analyticsSite.findUnique({
        where: { scopeType_scopeId: { scopeType: "external", scopeId } }
    });
    return row ? toSiteView(row) : null;
}

/**
 * Rename an external site or change its address. Services follow their own. With
 * its scope id, the owner's lock is taken and the address checked in the same
 * transaction, and the name of the site that already measures it comes back
 * instead of a change; null when it was saved.
 */
export async function updateExternalSite(
    siteId: string,
    name: string,
    hostname: string,
    scopeId?: string
): Promise<string | null> {
    const owner = scopeId ? externalSiteOwner(scopeId) : null;
    return prisma.$transaction(async (tx) => {
        if (owner) {
            await lockOwnerSites(tx, owner);
            const current = await tx.analyticsSite.findUnique({
                where: { id: siteId },
                select: { hostnames: true }
            });
            const wanted = hostname.trim().toLowerCase();
            const keeps = !!current && storedHosts(current.hostnames).includes(wanted);
            const taken = keeps ? null : await externalSiteWithHost(owner, hostname, scopeId, tx);
            if (taken !== null) return taken;
        }
        await tx.analyticsSite.update({
            where: { id: siteId },
            data: { name, hostnames: JSON.stringify(hostname ? [hostname] : []) }
        });
        return null;
    });
}

/** Remove an external site and, by cascade, everything it recorded. */
export async function deleteExternalSite(siteId: string): Promise<void> {
    // The recordings' files are not in the database, so they do not go by cascade.
    const owned = await prisma.analyticsSite.findFirst({ where: { id: siteId, scopeType: "external" }, select: { id: true } });
    // Loaded on demand: the recordings module reads the daily salt from this one.
    if (owned) await import("@/lib/analytics-replay").then((replays) => replays.discardSiteReplays([siteId])).catch((error) => console.error("polaris: could not remove a site's recordings:", error));
    const { count } = await prisma.analyticsSite.deleteMany({
        where: { id: siteId, scopeType: "external" }
    });
    // Shared under its record's id: nobody keeps a grant on a site that is gone.
    if (count > 0) await forgetSubject("analytics.site", siteId);
}

/** The external sites an account owns, newest first, bounded. */
export async function ownedExternalSites(
    ownerId: string
): Promise<{ scopeId: string; name: string }[]> {
    return prisma.analyticsSite.findMany({
        where: { scopeType: "external", scopeId: { startsWith: `${ownerId}:` } },
        orderBy: { createdAt: "desc" },
        take: EXTERNAL_SITE_CAP,
        select: { scopeId: true, name: true }
    });
}

/**
 * The first thing a site recorded, for the "check the installation" step: the
 * oldest event, and whether any of it came from the tracker rather than the edge
 * log (the tracker is the only source that sets a screen or a language, or that
 * sends a custom event).
 */
export async function firstRecorded(
    siteId: string
): Promise<{ at: string; path: string; tracker: boolean } | null> {
    const [first, tracked] = await Promise.all([
        prisma.analyticsEvent.findFirst({
            where: { siteId },
            orderBy: { at: "asc" },
            select: { at: true, path: true }
        }),
        prisma.analyticsSession.findFirst({
            where: { siteId, OR: [{ screen: { not: null } }, { language: { not: null } }] },
            select: { id: true }
        })
    ]);
    if (!first) return null;
    return { at: first.at.toISOString(), path: first.path, tracker: tracked !== null };
}

// --- recording --------------------------------------------------------------

export interface VisitInput {
    readonly siteId: string;
    readonly at: number;
    readonly ip: string;
    readonly userAgent: string | null;
    /** Path, with or without a query. */
    readonly url: string;
    readonly referrer?: string | null;
    /** The site's own hostname, so its internal links are not counted as referrals
     *  from itself. */
    readonly self?: string | null;
    readonly kind?: "pageview" | "event";
    /** Set by the edge-log ingest, whose page loads the tracker may already have counted. */
    readonly fromEdgeLog?: boolean;
    readonly name?: string | null;
    readonly props?: Record<string, unknown> | null;
    readonly language?: string | null;
    readonly screen?: string | null;
    readonly timezone?: string | null;
    readonly countryHeader?: string | null;
    /** Milliseconds the visitor spent, when the source can measure it. */
    readonly durationMs?: number | null;
    /** The site's own id for this visitor, from `polaris.identify()`. */
    readonly distinctId?: string | null;
    /** What `polaris.identify()` said about the visitor. */
    readonly data?: Record<string, unknown> | null;
    /** How far down the page being left was scrolled, 0-100, on a leave beat. */
    readonly scroll?: number | null;
    /** The `Accept-Language` header, for a source (the edge log) with nothing better. */
    readonly acceptLanguage?: string | null;
    /** The low-entropy client hints the request carried. */
    readonly clientHints?: { brands?: string | null; mobile?: string | null; platform?: string | null } | null;
    /** What the tracker read with `getHighEntropyValues`, when the site asked for it. */
    readonly deviceHints?: { mobile?: boolean; model?: string; platformVersion?: string } | null;
    /** The browser's fingerprint digests, to be keyed into the site's visitor id. */
    readonly fingerprint?: string | null;
    readonly viewport?: string | null;
    readonly pixelRatio?: number | null;
}

/** The visitor id for a beat, or null when the site has it off or the beat has no fingerprint. */
async function visitorKeyOf(input: VisitInput): Promise<string | null> {
    if (!input.fingerprint) return null;
    const options = await readTrackerOptions(input.siteId);
    return options.visitorId ? visitorKeyFor(input.siteId, input.fingerprint) : null;
}

/** Whether this site ignores this visit: an excluded page or an ignored address.
 *  Counted as turned away, so the site's screen can say why it is missing. */
async function ignored(input: VisitInput, path: string): Promise<boolean> {
    const rules = await siteRules(input.siteId);
    if (rules.ignoredIps.length && visitIpIgnored(rules.ignoredIps, input.ip)) {
        recordRejection(input.siteId, "ip", input.at);
        return true;
    }
    if (!rules.excludedPaths.some((pattern) => visitPathMatches(pattern, path))) return false;
    recordRejection(input.siteId, "path", input.at);
    return true;
}

/**
 * Record one visit beat.
 *
 * Idempotent per session in the sense that matters: the session row is upserted and
 * its clock extended, so the same visitor arriving over and over produces one
 * session and many events rather than many sessions. A beat that only extends the
 * clock (a duration report at the end of a page) writes no event.
 */
export async function recordVisit(input: VisitInput): Promise<void> {
    const settings = await getAnalyticsSettings();
    const options = await readTrackerOptions(input.siteId);
    const agent = parseVisitAgent(input.userAgent, {
        brands: input.clientHints?.brands ?? null,
        platform: input.clientHints?.platform ?? null,
        mobile:
            input.deviceHints?.mobile === undefined
                ? (input.clientHints?.mobile ?? null)
                : input.deviceHints.mobile
                  ? "?1"
                  : "?0",
        model: input.deviceHints?.model ?? null,
        platformVersion: input.deviceHints?.platformVersion ?? null
    });
    if (agent.device === "bot" && !settings.countBots) {
        recordRejection(input.siteId, "bot", input.at);
        return;
    }

    const [path, query] = splitUrl(input.url);
    if (await ignored(input, path)) return;
    const source = parseVisitSource(input.referrer ?? null, query, input.self ?? null);
    const salt = await dailySalt(input.at);
    const sessionId = await visitSessionId({
        salt,
        siteId: input.siteId,
        ip: input.ip,
        userAgent: input.userAgent ?? ""
    });

    const at = new Date(input.at);
    const kind = input.kind ?? "pageview";
    // A load the script on the page already reported is not a second view.
    if (
        input.fromEdgeLog &&
        kind === "pageview" &&
        (await trackerCountedLoad({
            sessionId,
            path: groupVisitPath(path, pathGrouping(options)),
            at: input.at
        }))
    ) {
        return;
    }
    const language = input.language ?? parseLanguage(input.acceptLanguage);
    // The proxy's own header when there is one, then the address, then - for a
    // tracker visit on a server that has no geo database yet - the time zone.
    const country =
        resolveCountry(input.countryHeader ?? null, null) ??
        countryOf(input.ip) ??
        resolveCountry(null, input.timezone ?? null);
    // A duration beat says the visit lasted this long from its start, which is a
    // better last-seen than "now" for a tab that was closed a while ago.
    const lastSeen = input.durationMs && input.durationMs > 0 ? new Date(input.at) : at;

    // The person this visit belongs to, when there is a way to say who: a visitor
    // id from the fingerprint, or the site's own id from `polaris.identify()`.
    const visitorKey = await visitorKeyOf(input);
    const visitorId = await resolveVisitor({
        siteId: input.siteId,
        visitorKey,
        distinctId: input.distinctId,
        traits: input.data ?? null,
        email: emailFromTraits(input.data),
        country,
        at: input.at
    });

    const common = {
        lastSeenAt: lastSeen,
        ...(visitorId ? { visitorId } : {}),
        ...(visitorKey ? { visitorKey } : {}),
        ...(input.viewport ? { viewport: input.viewport } : {}),
        ...(input.pixelRatio ? { pixelRatio: input.pixelRatio } : {}),
        // These can arrive on a later beat than the first - the tracker knows the
        // screen and time zone, the edge log does not - so a known value replaces an
        // unknown one and never the other way round.
        ...(country ? { country } : {}),
        ...(language ? { language } : {}),
        ...(input.screen ? { screen: input.screen } : {}),
        ...(input.distinctId ? { distinctId: input.distinctId } : {}),
        ...(input.data ? { data: JSON.stringify(input.data) } : {})
    };

    const session = await prisma.analyticsSession.upsert({
        where: { id: sessionId },
        create: {
            id: sessionId,
            siteId: input.siteId,
            startedAt: at,
            lastSeenAt: lastSeen,
            views: kind === "pageview" ? 1 : 0,
            // The network by default, the whole address only on a site that asked.
            ip: storedVisitIp(input.ip, options.storeIp),
            visitorId,
            visitorKey,
            deviceBrand: agent.brand ?? null,
            deviceModel: agent.model ?? null,
            viewport: input.viewport ?? null,
            pixelRatio: input.pixelRatio ?? null,
            browser: agent.browser,
            os: agent.os,
            device: agent.device,
            country,
            language: language ?? null,
            screen: input.screen ?? null,
            referrerKind: source.kind,
            referrerSource: source.source,
            campaign: source.campaign,
            medium: source.medium,
            term: source.term ?? null,
            content: source.content ?? null,
            browserVersion: agent.browserVersion ?? null,
            osVersion: agent.osVersion ?? null,
            distinctId: input.distinctId ?? null,
            data: input.data ? JSON.stringify(input.data) : null
        },
        update: {
            ...common,
            ...(kind === "pageview" ? { views: { increment: 1 } } : {})
        }
    });
    await completeAgent(session, agent);

    if (kind === "event" && !input.name) return;
    const grouped = groupVisitPath(path, pathGrouping(options));
    await prisma.analyticsEvent.create({
        data: {
            siteId: input.siteId,
            sessionId,
            at,
            kind,
            name: input.name ?? null,
            path: grouped,
            rawPath: grouped === path ? null : path,
            props: input.props ? JSON.stringify(input.props) : null
        }
    });
}

/**
 * A session first written from the edge log by a request that said nothing about
 * itself is left Unknown, and the tracker beat that follows knows better. A known
 * value fills an unknown one and never the other way round.
 */
async function completeAgent(
    session: { id: string; browser: string; os: string; device: string; deviceBrand: string | null; deviceModel: string | null },
    agent: ReturnType<typeof parseVisitAgent>
): Promise<void> {
    const fill: Record<string, string | null> = {};
    if (session.browser === "Unknown" && agent.browser !== "Unknown") {
        fill.browser = agent.browser;
        fill.browserVersion = agent.browserVersion ?? null;
    }
    if (session.os === "Unknown" && agent.os !== "Unknown") {
        fill.os = agent.os;
        fill.osVersion = agent.osVersion ?? null;
    }
    if (session.device === "unknown" && agent.device !== "unknown") fill.device = agent.device;
    if (!session.deviceBrand && agent.brand) fill.deviceBrand = agent.brand;
    if (!session.deviceModel && agent.model) fill.deviceModel = agent.model;
    if (Object.keys(fill).length === 0) return;
    await prisma.analyticsSession.update({ where: { id: session.id }, data: fill });
}

/** Extend a visit without recording a page: what the tracker sends when a page is
 *  left, so the visit has a measured length instead of only a start. */
export async function recordVisitLeave(input: VisitInput): Promise<void> {
    const salt = await dailySalt(input.at);
    const sessionId = await visitSessionId({
        salt,
        siteId: input.siteId,
        ip: input.ip,
        userAgent: input.userAgent ?? ""
    });
    await prisma.analyticsSession.updateMany({
        where: { id: sessionId, siteId: input.siteId },
        data: { lastSeenAt: new Date(input.at) }
    });

    // The scroll depth and time of the view being left: the latest view of that
    // page in this visit that has none yet, so a repeated beat fills nothing twice.
    const engagedMs =
        input.durationMs && input.durationMs > 0 ? Math.min(input.durationMs, 86_400_000) : null;
    const scrollPct =
        typeof input.scroll === "number"
            ? Math.max(0, Math.min(100, Math.round(input.scroll)))
            : null;
    if (engagedMs === null && scrollPct === null) return;
    const [path] = splitUrl(input.url);
    const view = await prisma.analyticsEvent.findFirst({
        where: {
            sessionId,
            siteId: input.siteId,
            kind: "pageview",
            path: groupVisitPath(path, pathGrouping(await readTrackerOptions(input.siteId))),
            engagedMs: null,
            scrollPct: null
        },
        orderBy: { at: "desc" },
        select: { id: true }
    });
    if (view)
        await prisma.analyticsEvent.updateMany({
            where: { id: view.id },
            data: { engagedMs, scrollPct }
        });
}

/**
 * Keep the Core Web Vitals the tracker measured on the page being left.
 *
 * Starts no visit: vitals without a recorded view are a page nobody counted
 * (an excluded page, an ignored address, a bot), and keeping them would rate a
 * page the totals say was never seen.
 */
export async function recordVisitVitals(input: VisitInput, vitals: WebVitalsInput): Promise<void> {
    const [path] = splitUrl(input.url);
    if (await ignored(input, path)) return;
    const salt = await dailySalt(input.at);
    const sessionId = await visitSessionId({
        salt,
        siteId: input.siteId,
        ip: input.ip,
        userAgent: input.userAgent ?? ""
    });
    const session = await prisma.analyticsSession.findFirst({
        where: { id: sessionId, siteId: input.siteId },
        select: { id: true }
    });
    if (!session) return;
    await prisma.analyticsVital.create({
        data: {
            siteId: input.siteId,
            sessionId,
            at: new Date(input.at),
            path: groupVisitPath(path, pathGrouping(await readTrackerOptions(input.siteId))),
            lcp: vitals.lcp ?? null,
            inp: vitals.inp ?? null,
            cls: vitals.cls ?? null,
            fcp: vitals.fcp ?? null,
            ttfb: vitals.ttfb ?? null
        }
    });
}

/**
 * Name the visitor, from `polaris.identify()`.
 *
 * The person is upserted whether or not a visit exists yet - identifying before
 * the first page view is the normal order on a page that signs somebody in - and
 * the visit of today, when there is one, is tied to them.
 */
export async function recordVisitIdentify(input: VisitInput): Promise<void> {
    const visitorKey = await visitorKeyOf(input);
    const options = await readTrackerOptions(input.siteId);
    // What the browser stated about the device, when the site asked for it: the
    // exact system (Windows 11, not just "10 or 11") and the model.
    const detail = options.deviceDetail && input.deviceHints ? input.deviceHints : null;
    if (!input.distinctId && !input.data && !visitorKey && !detail) return;
    const visitorId = await resolveVisitor({
        siteId: input.siteId,
        visitorKey,
        distinctId: input.distinctId,
        traits: input.data ?? null,
        email: emailFromTraits(input.data),
        at: input.at
    });
    const salt = await dailySalt(input.at);
    const sessionId = await visitSessionId({
        salt,
        siteId: input.siteId,
        ip: input.ip,
        userAgent: input.userAgent ?? ""
    });
    await prisma.analyticsSession.updateMany({
        where: { id: sessionId, siteId: input.siteId },
        data: {
            ...(input.distinctId ? { distinctId: input.distinctId } : {}),
            ...(input.data ? { data: JSON.stringify(input.data) } : {}),
            ...(visitorId ? { visitorId } : {}),
            ...(visitorKey ? { visitorKey } : {}),
            ...(input.viewport ? { viewport: input.viewport } : {}),
            ...(input.pixelRatio ? { pixelRatio: input.pixelRatio } : {})
        }
    });
    if (!detail) return;
    const agent = parseVisitAgent(input.userAgent, {
        brands: input.clientHints?.brands ?? null,
        platform: input.clientHints?.platform ?? null,
        mobile: detail.mobile === undefined ? null : detail.mobile ? "?1" : "?0",
        model: detail.model ?? null,
        platformVersion: detail.platformVersion ?? null
    });
    await prisma.analyticsSession.updateMany({
        where: { id: sessionId, siteId: input.siteId },
        data: {
            ...(agent.osVersion ? { osVersion: agent.osVersion } : {}),
            ...(agent.model ? { deviceModel: agent.model } : {}),
            ...(agent.brand ? { deviceBrand: agent.brand } : {})
        }
    });
}

// --- reading ----------------------------------------------------------------

export interface AnalyticsView extends VisitReport {
    readonly site: AnalyticsSiteView;
    readonly from: number;
    readonly to: number;
    /** Visitors active in the last five minutes. */
    readonly online: number;
    /** Whether these numbers came from the per-visit rows or from the daily totals.
     *  The screen says which, because the two do not answer the same questions. */
    readonly source: "raw" | "daily";
    /** The dimensions this source cannot answer, so the screen can say why a panel is
     *  empty instead of implying nobody used a screen size all quarter. */
    readonly unavailable: readonly VisitDimension[];
    /** Filters were asked for over a window only the daily totals answer, which
     *  cannot be narrowed - so these numbers are unfiltered and the screen says so. */
    readonly filtersIgnored: boolean;
}

/**
 * Longest window still answered from the per-visit rows.
 *
 * Past this the daily totals are read instead. Not an optimization - a year of raw
 * requests on a busy service is millions of rows, and loading them to draw twelve
 * bars would take the process down. It is also why the rollup exists.
 */
const RAW_MAX_MS = 31 * 86_400_000;

/** A backstop for a service that gets a month of traffic in a day. Reaching it means
 *  the window is reported as truncated rather than silently wrong. */
const RAW_EVENT_CAP = 200_000;

/** What only the per-visit rows can answer. */
const RAW_ONLY: readonly VisitDimension[] = [
    "entry",
    "exit",
    "campaign",
    "term",
    "content",
    "browserVersion",
    "osVersion",
    "language",
    "screen",
    "ip"
];

export async function readAnalytics(
    site: AnalyticsSiteView,
    range: VisitRange,
    now = Date.now(),
    filters: readonly VisitFilter[] = []
): Promise<AnalyticsView> {
    const spec = VISIT_RANGE_SPEC[range];
    const from = now - spec.ms;
    const narrow = sessionWhere(filters);
    const online = await prisma.analyticsSession.count({
        where: { siteId: site.id, lastSeenAt: { gte: new Date(now - 5 * 60 * 1000) }, ...narrow }
    });

    if (spec.ms > RAW_MAX_MS) {
        const report = await reportFromDays(site.id, from, now, spec.buckets);
        return {
            ...report,
            site,
            from,
            to: now,
            online,
            source: "daily",
            unavailable: RAW_ONLY,
            filtersIgnored: filters.length > 0
        };
    }

    const report = await rawVisitReport(site.id, from, now, filters, { buckets: spec.buckets });
    return {
        ...report,
        site,
        from,
        to: now,
        online,
        source: "raw",
        unavailable: [],
        filtersIgnored: false
    };
}

/**
 * The report read from the raw rows of one window: the sessions seen in it and
 * at most `RAW_EVENT_CAP` of its events. The overview and the paged rankings
 * (`analytics-lists.ts`) both read through here, so they cannot count apart.
 */
export async function rawVisitReport(
    siteId: string,
    from: number,
    to: number,
    filters: readonly VisitFilter[],
    shape: { buckets: number; limit?: number }
): Promise<VisitReport> {
    const narrow = sessionWhere(filters);
    const [sessions, events] = await Promise.all([
        prisma.analyticsSession.findMany({
            where: { siteId, lastSeenAt: { gte: new Date(from) }, ...narrow },
            orderBy: { startedAt: "asc" }
        }),
        prisma.analyticsEvent.findMany({
            where: {
                siteId,
                kind: { not: "resource" },
                at: { gte: new Date(from), lt: new Date(to) },
                ...(filters.length ? { session: { is: narrow } } : {})
            },
            orderBy: { at: "asc" },
            take: RAW_EVENT_CAP,
            select: { sessionId: true, at: true, kind: true, name: true, path: true }
        })
    ]);
    return reportVisits({
        sessions: sessions.map(toSessionRow),
        events: events.map(toEventRow),
        from,
        to,
        buckets: shape.buckets,
        ...(shape.limit ? { limit: shape.limit } : {})
    });
}

/**
 * The same report, rebuilt from the daily totals.
 *
 * Coarser by construction: a day is the smallest bucket, and the dimensions the
 * rollup does not carry come back empty rather than approximated. Visitors are
 * summed across days, which counts a person who came back on two days twice - the
 * only thing it can mean when sessions are cookieless and rotate daily, and what the
 * screen labels it as.
 */
async function reportFromDays(
    siteId: string,
    from: number,
    to: number,
    buckets: number
): Promise<VisitReport> {
    const rows = await prisma.analyticsDay.findMany({
        where: { siteId, day: { gte: new Date(visitDay(from)), lt: new Date(to) } },
        orderBy: { day: "asc" }
    });

    const totals = rows.filter((row) => row.dimension === "total");
    const views = totals.reduce((sum, row) => sum + row.views, 0);
    const visitors = totals.reduce((sum, row) => sum + row.visitors, 0);
    const bounces = totals.reduce((sum, row) => sum + row.bounces, 0);
    const durationSec = totals.reduce((sum, row) => sum + row.durationSec, 0);
    const measured = totals.reduce((sum, row) => sum + row.measured, 0);

    const width = Math.max(1, (to - from) / Math.max(1, buckets));
    const slots = Array.from({ length: Math.max(1, buckets) }, (_, index) => ({
        t: Math.round(from + index * width),
        views: 0,
        visitors: 0
    }));
    for (const row of totals) {
        const slot =
            slots[
                Math.min(
                    slots.length - 1,
                    Math.max(0, Math.floor((row.day.getTime() - from) / width))
                )
            ];
        if (!slot) continue;
        slot.views += row.views;
        slot.visitors += row.visitors;
    }

    const rank = (dimension: VisitDimension) => {
        const tally = new Map<string, { visitors: number; views: number }>();
        for (const row of rows) {
            if (row.dimension !== dimension) continue;
            const cell = tally.get(row.value) ?? { visitors: 0, views: 0 };
            cell.visitors += row.visitors;
            cell.views += row.views;
            tally.set(row.value, cell);
        }
        return [...tally]
            .map(([key, cell]) => ({ key, ...cell }))
            .sort(
                (a, b) => b.visitors - a.visitors || b.views - a.views || (a.key < b.key ? -1 : 1)
            )
            .slice(0, 10);
    };

    const empty: VisitRow[] = [];
    return {
        overview: {
            visitors,
            sessions: visitors,
            views,
            events: rows
                .filter((row) => row.dimension === "event")
                .reduce((sum, row) => sum + row.views, 0),
            bounceRate: visitors > 0 ? bounces / visitors : null,
            avgVisitSec: measured > 0 ? Math.round(durationSec / measured) : null,
            viewsPerSession: visitors > 0 ? views / visitors : null
        },
        series: slots,
        breakdowns: {
            path: rank("path"),
            entry: empty,
            exit: empty,
            referrer: rank("referrer"),
            channel: rank("channel"),
            campaign: empty,
            term: empty,
            content: empty,
            browser: rank("browser"),
            browserVersion: empty,
            os: rank("os"),
            osVersion: empty,
            device: rank("device"),
            country: rank("country"),
            language: empty,
            screen: empty,
            event: rank("event"),
            ip: empty
        }
    };
}

/** The most recent visits, for the live list. Sessions rather than events: the
 *  question this answers is "who is here", not "what was fetched". */
export async function recentVisits(
    siteId: string,
    limit = 25,
    options: { filters?: readonly VisitFilter[]; before?: Date | null } = {}
) {
    const sessions = await prisma.analyticsSession.findMany({
        where: {
            siteId,
            ...(options.before ? { lastSeenAt: { lt: options.before } } : {}),
            ...sessionWhere(options.filters ?? [])
        },
        orderBy: { lastSeenAt: "desc" },
        take: Math.min(limit, 200)
    });
    const ids = sessions.map((session) => session.id);
    const events = ids.length
        ? await prisma.analyticsEvent.findMany({
              where: { sessionId: { in: ids }, kind: { not: "resource" } },
              orderBy: { at: "desc" },
              select: { sessionId: true, kind: true, path: true, at: true }
          })
        : [];
    const latest = new Map<string, { path: string; at: Date }>();
    const hits = new Map<string, number[]>();
    for (const event of events) {
        const list = hits.get(event.sessionId) ?? [];
        list.push(event.at.getTime());
        hits.set(event.sessionId, list);
        if (event.kind === "pageview" && !latest.has(event.sessionId)) latest.set(event.sessionId, event);
    }

    return sessions.map((session) => ({
        id: session.id,
        ip: session.ip,
        browser: session.browser,
        os: session.os,
        device: session.device,
        country: session.country,
        language: session.language,
        referrerKind: session.referrerKind,
        referrerSource: session.referrerSource,
        distinctId: session.distinctId,
        views: session.views,
        startedAt: session.startedAt.toISOString(),
        lastSeenAt: session.lastSeenAt.toISOString(),
        durationSec: activeSeconds(hits.get(session.id) ?? [], session.lastSeenAt.getTime()),
        lastPath: latest.get(session.id)?.path ?? null
    }));
}

function toSessionRow(session: {
    id: string;
    startedAt: Date;
    lastSeenAt: Date;
    views: number;
    ip: string | null;
    browser: string;
    os: string;
    device: string;
    country: string | null;
    language: string | null;
    screen: string | null;
    referrerKind: string;
    referrerSource: string | null;
    campaign: string | null;
    medium: string | null;
    term: string | null;
    content: string | null;
    browserVersion: string | null;
    osVersion: string | null;
}): VisitSessionRow {
    return {
        id: session.id,
        startedAt: session.startedAt.getTime(),
        lastSeenAt: session.lastSeenAt.getTime(),
        views: session.views,
        ip: session.ip,
        browser: session.browser,
        os: session.os,
        device: session.device,
        country: session.country,
        language: session.language,
        screen: session.screen,
        referrerKind: session.referrerKind,
        referrerSource: session.referrerSource,
        campaign: session.campaign,
        medium: session.medium,
        term: session.term,
        content: session.content,
        browserVersion: session.browserVersion,
        osVersion: session.osVersion
    };
}

function toEventRow(event: {
    sessionId: string;
    at: Date;
    kind: string;
    name: string | null;
    path: string;
}): VisitEventRow {
    return {
        sessionId: event.sessionId,
        at: event.at.getTime(),
        kind: event.kind === "event" ? "event" : "pageview",
        name: event.name,
        path: event.path
    };
}

function splitUrl(url: string): [string, string | null] {
    const trimmed = url.trim() || "/";
    // Only the path is trusted from a client. An absolute URL is reduced to its path
    // rather than rejected, because a tracker on a page with a base tag will send one.
    const withoutOrigin = /^https?:\/\//i.test(trimmed)
        ? trimmed.replace(/^https?:\/\/[^/]*/i, "") || "/"
        : trimmed;
    const hash = withoutOrigin.split("#")[0] ?? "/";
    const index = hash.indexOf("?");
    if (index === -1) return [hash || "/", null];
    return [hash.slice(0, index) || "/", hash.slice(index + 1)];
}

function safeJson(raw: string | null): unknown {
    if (!raw) return null;
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}
