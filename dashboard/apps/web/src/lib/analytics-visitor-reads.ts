/**
 * Reading the people a site knows: a page of them, one of them whole, and the
 * edit of what is known about them. Every query is scoped to one site and bounded;
 * the list is a keyset walk over (last seen, id) so a site with millions of
 * visitors pages as fast as one with ten.
 */

import { Prisma, prisma } from "@polaris/db";
import { mergeTraits, readTraits, emailFromTraits, type Traits } from "@/lib/analytics-visitors";

export const VISITOR_PAGE = 40;
const PROFILE_SESSIONS = 50;
const PROFILE_EVENTS = 100;

export interface VisitorRow {
    readonly id: string;
    readonly distinctId: string | null;
    readonly email: string | null;
    readonly country: string | null;
    readonly firstSeen: string;
    readonly lastSeen: string;
    readonly sessions: number;
    /** The first few traits, enough to tell people apart in a list. */
    readonly traits: Traits;
}

export interface VisitorPage {
    readonly items: readonly VisitorRow[];
    readonly next: string | null;
}

export const VISITOR_SORTS = ["lastSeen", "firstSeen"] as const;
export type VisitorSort = (typeof VISITOR_SORTS)[number];

function encodeCursor(at: Date, id: string): string {
    return Buffer.from(JSON.stringify([at.getTime(), id])).toString("base64url");
}

function decodeCursor(raw: string | null): { at: Date; id: string } | null {
    if (!raw) return null;
    try {
        const [at, id] = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as [number, string];
        return typeof at === "number" && typeof id === "string" ? { at: new Date(at), id } : null;
    } catch {
        return null;
    }
}

/**
 * A page of a site's visitors, newest first. `query` finds a visitor by the
 * start of their id or email, or by their exact email.
 */
export async function listVisitors(
    siteId: string,
    options: { query: string; sort: VisitorSort; cursor: string | null }
): Promise<VisitorPage> {
    const query = options.query.trim().slice(0, 100);
    const cursor = decodeCursor(options.cursor);
    const field = options.sort;
    const found = await prisma.analyticsVisitor.findMany({
        where: {
            siteId,
            ...(query
                ? {
                      OR: [
                          { distinctId: { startsWith: query, mode: "insensitive" } },
                          { email: { startsWith: query.toLowerCase() } }
                      ]
                  }
                : {}),
            ...(cursor
                ? {
                      OR: [
                          { [field]: { lt: cursor.at } },
                          { [field]: cursor.at, id: { lt: cursor.id } }
                      ]
                  }
                : {})
        },
        orderBy: [{ [field]: "desc" }, { id: "desc" }],
        take: VISITOR_PAGE + 1,
        select: { id: true, distinctId: true, email: true, country: true, firstSeen: true, lastSeen: true, traits: true }
    });
    const page = found.slice(0, VISITOR_PAGE);
    const counts = page.length
        ? await prisma.analyticsSession.groupBy({
              by: ["visitorId"],
              where: { siteId, visitorId: { in: page.map((visitor) => visitor.id) } },
              _count: { _all: true }
          })
        : [];
    const bySession = new Map(counts.map((row) => [row.visitorId, row._count._all]));
    const last = page[page.length - 1];
    return {
        items: page.map((visitor) => ({
            id: visitor.id,
            distinctId: visitor.distinctId,
            email: visitor.email,
            country: visitor.country,
            firstSeen: visitor.firstSeen.toISOString(),
            lastSeen: visitor.lastSeen.toISOString(),
            sessions: bySession.get(visitor.id) ?? 0,
            traits: Object.fromEntries(Object.entries(readTraits(visitor.traits)).slice(0, 4))
        })),
        next: found.length > VISITOR_PAGE && last ? encodeCursor(last[field], last.id) : null
    };
}

export interface VisitorProfile {
    readonly id: string;
    readonly distinctId: string | null;
    readonly email: string | null;
    readonly country: string | null;
    readonly firstSeen: string;
    readonly lastSeen: string;
    readonly traits: Traits;
    /** Browsers known to be this person's. */
    readonly browsers: number;
    readonly sessionCount: number;
    readonly sessions: readonly {
        id: string;
        startedAt: string;
        lastSeenAt: string;
        views: number;
        browser: string;
        os: string;
        device: string;
        deviceBrand: string | null;
        deviceModel: string | null;
        country: string | null;
        city: string | null;
        region: string | null;
        screen: string | null;
        referrerKind: string;
        referrerSource: string | null;
    }[];
    /** Each device they used, with how often and when last. */
    readonly devices: readonly {
        browser: string;
        os: string;
        device: string;
        brand: string | null;
        model: string | null;
        sessions: number;
        lastSeen: string;
    }[];
    readonly events: readonly { at: string; kind: string; name: string | null; path: string }[];
    /** What they paid, a row per currency: amounts in two currencies are never added. */
    readonly spent: readonly { currency: string; total: string; payments: number }[];
}

/** The payments their visits sent: events with a numeric `revenue`, as the revenue
 *  report counts them. */
function visitorSpent(
    siteId: string,
    visitorId: string
): Promise<{ currency: string; total: string; payments: number }[]> {
    return prisma.$queryRaw(Prisma.sql`
        SELECT upper(coalesce(e.props::jsonb ->> 'currency', '')) AS currency,
               sum((e.props::jsonb ->> 'revenue')::numeric)::text AS total, count(*)::int AS payments
        FROM "AnalyticsSession" s JOIN "AnalyticsEvent" e ON e."sessionId" = s.id
        WHERE s."siteId" = ${siteId}::uuid AND s."visitorId" = ${visitorId}::uuid AND e.kind = 'event'
          AND e.props IS NOT NULL AND jsonb_typeof(e.props::jsonb -> 'revenue') = 'number'
        GROUP BY 1 ORDER BY payments DESC LIMIT 5
    `);
}

/** One visitor of a site, whole; null when the site has no such visitor. */
export async function readVisitor(siteId: string, visitorId: string): Promise<VisitorProfile | null> {
    const visitor = await prisma.analyticsVisitor.findFirst({ where: { id: visitorId, siteId } });
    if (!visitor) return null;
    const [browsers, sessionCount, sessions, devices, events, spent] = await Promise.all([
        prisma.analyticsVisitorKey.count({ where: { siteId, visitorId } }),
        prisma.analyticsSession.count({ where: { siteId, visitorId } }),
        prisma.analyticsSession.findMany({
            where: { siteId, visitorId },
            orderBy: { startedAt: "desc" },
            take: PROFILE_SESSIONS,
            select: {
                id: true,
                startedAt: true,
                lastSeenAt: true,
                views: true,
                browser: true,
                os: true,
                device: true,
                deviceBrand: true,
                deviceModel: true,
                country: true,
                city: true,
                region: true,
                screen: true,
                referrerKind: true,
                referrerSource: true
            }
        }),
        prisma.analyticsSession.groupBy({
            by: ["browser", "os", "device", "deviceBrand", "deviceModel"],
            where: { siteId, visitorId },
            _count: { _all: true },
            _max: { lastSeenAt: true },
            orderBy: { _max: { lastSeenAt: "desc" } },
            take: 20
        }),
        prisma.analyticsEvent.findMany({
            where: { siteId, kind: { not: "resource" }, session: { is: { visitorId } } },
            orderBy: { at: "desc" },
            take: PROFILE_EVENTS,
            select: { at: true, kind: true, name: true, path: true }
        }),
        visitorSpent(siteId, visitorId)
    ]);
    return {
        id: visitor.id,
        distinctId: visitor.distinctId,
        email: visitor.email,
        country: visitor.country,
        firstSeen: visitor.firstSeen.toISOString(),
        lastSeen: visitor.lastSeen.toISOString(),
        traits: readTraits(visitor.traits),
        browsers,
        sessionCount,
        sessions: sessions.map((row) => ({
            ...row,
            startedAt: row.startedAt.toISOString(),
            lastSeenAt: row.lastSeenAt.toISOString()
        })),
        devices: devices.map((row) => ({
            browser: row.browser,
            os: row.os,
            device: row.device,
            brand: row.deviceBrand,
            model: row.deviceModel,
            sessions: row._count._all,
            lastSeen: (row._max.lastSeenAt ?? visitor.lastSeen).toISOString()
        })),
        events: events.map((event) => ({ ...event, at: event.at.toISOString() })),
        spent
    };
}

/**
 * Change what is known about somebody: `set` is merged in and `remove` takes keys
 * out. The email column follows the `email` trait.
 */
export async function editVisitorTraits(
    siteId: string,
    visitorId: string,
    change: { set: Record<string, string | number | boolean>; remove: readonly string[] }
): Promise<Traits | null> {
    const visitor = await prisma.analyticsVisitor.findFirst({ where: { id: visitorId, siteId } });
    if (!visitor) return null;
    const said: Record<string, string | number | boolean | null> = { ...change.set };
    for (const key of change.remove) said[key] = null;
    const traits = mergeTraits(readTraits(visitor.traits), said);
    const email = emailFromTraits(traits);
    await prisma.analyticsVisitor.update({
        where: { id: visitorId },
        data: { traits: JSON.stringify(traits), ...(email ? { email } : change.remove.includes("email") ? { email: null } : {}) }
    });
    return traits;
}

/** Everything held about one visitor, for an export a person asked for. */
export async function exportVisitor(siteId: string, visitorId: string): Promise<unknown | null> {
    const profile = await readVisitor(siteId, visitorId);
    if (!profile) return null;
    const sessions = await prisma.analyticsSession.findMany({
        where: { siteId, visitorId },
        orderBy: { startedAt: "asc" },
        take: 5000,
        include: { events: { orderBy: { at: "asc" }, take: 5000 } }
    });
    return {
        visitor: {
            id: profile.id,
            distinctId: profile.distinctId,
            email: profile.email,
            country: profile.country,
            firstSeen: profile.firstSeen,
            lastSeen: profile.lastSeen,
            traits: profile.traits
        },
        devices: profile.devices,
        sessions: sessions.map((session) => ({
            id: session.id,
            startedAt: session.startedAt.toISOString(),
            lastSeenAt: session.lastSeenAt.toISOString(),
            views: session.views,
            browser: session.browser,
            os: session.os,
            device: session.device,
            deviceBrand: session.deviceBrand,
            deviceModel: session.deviceModel,
            country: session.country,
            language: session.language,
            screen: session.screen,
            viewport: session.viewport,
            referrerKind: session.referrerKind,
            referrerSource: session.referrerSource,
            campaign: session.campaign,
            events: session.events.map((event) => ({
                at: event.at.toISOString(),
                kind: event.kind,
                name: event.name,
                path: event.rawPath ?? event.path,
                props: event.props ? safeJson(event.props) : null
            }))
        }))
    };
}

function safeJson(raw: string): unknown {
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}
