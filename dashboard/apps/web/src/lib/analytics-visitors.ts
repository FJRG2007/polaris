/**
 * Who a site's visits belong to.
 *
 * A visit by itself is one sitting on one day. A visitor is the person across
 * those: named by the site (`polaris.identify()` or the API) or recognized by the
 * visitor id (the per-site keyed fingerprint). Identifying is an upsert on the
 * person, not on a visit, so it works before the first page view and survives the
 * daily salt. Naming a browser that was only recognized aliases the two into one
 * row, and what is known about somebody is merged, never overwritten.
 */

import { prisma } from "@polaris/db";
import { createHash } from "node:crypto";
import { distinctIdSchema, groupVisitPath, visitorEmailSchema } from "@polaris/core";
import { mergedInto } from "@/lib/analytics-visitor-merge";

/** Traits a visitor may carry in all. A call carries at most 50 of them. */
export const TRAITS_MAX_TOTAL = 200;

export type Traits = Record<string, string | number | boolean>;

export interface VisitorFacts {
    readonly siteId: string;
    /** The visitor id of the browser, when there is one. */
    readonly visitorKey?: string | null;
    readonly distinctId?: string | null;
    readonly email?: string | null;
    /** Merged into what is known; `null` removes a key. */
    readonly traits?: Record<string, unknown> | null;
    readonly country?: string | null;
    readonly at: number;
}

const SEEN_MS = 60_000;
/** Visitor ids already resolved, so a busy visitor costs a lookup once a minute. */
const recent = new Map<string, { visitorId: string; at: number }>();

function remember(siteId: string, visitorKey: string, visitorId: string, at: number): void {
    if (recent.size > 20_000) recent.clear();
    recent.set(`${siteId}:${visitorKey}`, { visitorId, at });
}

/** Drop the resolved browsers held in memory, after visitors were merged or split. */
export function forgetRecentVisitors(): void {
    recent.clear();
}

/** Parse a stored traits object; anything unreadable is nothing known. */
export function readTraits(raw: string | null | undefined): Traits {
    try {
        const parsed: unknown = JSON.parse(raw ?? "{}");
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
        const out: Traits = {};
        for (const [key, value] of Object.entries(parsed)) {
            if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") out[key] = value;
        }
        return out;
    } catch {
        return {};
    }
}

/** What is known, plus what was just said. A key said as `null` is dropped. */
export function mergeTraits(known: Traits, said: Record<string, unknown> | null | undefined): Traits {
    if (!said) return known;
    const out: Traits = { ...known };
    for (const [key, value] of Object.entries(said)) {
        if (value === null) delete out[key];
        else if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") continue;
        else if (key in out || Object.keys(out).length < TRAITS_MAX_TOTAL) out[key] = value;
    }
    return out;
}

/** The email a trait bag carries, when it carries a valid one. */
export function emailFromTraits(traits: Record<string, unknown> | null | undefined): string | null {
    const parsed = visitorEmailSchema.safeParse(traits?.email);
    return parsed.success ? parsed.data : null;
}

function isUniqueRace(error: unknown): boolean {
    return typeof error === "object" && error !== null && (error as { code?: string }).code === "P2002";
}

/**
 * Find or make the person these facts are about, fold the facts into them, and
 * return their id. Null when there is nothing to name them by.
 */
export async function resolveVisitor(facts: VisitorFacts): Promise<string | null> {
    const distinctId = distinctIdSchema.safeParse(facts.distinctId).success ? facts.distinctId!.trim() : null;
    const visitorKey = facts.visitorKey || null;
    if (!distinctId && !visitorKey) return null;

    // The common case, a browser already known with nothing new to say.
    if (!distinctId && visitorKey && !facts.traits && !facts.email) {
        const hit = recent.get(`${facts.siteId}:${visitorKey}`);
        if (hit && facts.at - hit.at < SEEN_MS) return hit.visitorId;
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
            return await resolveOnce(facts, distinctId, visitorKey);
        } catch (error) {
            // Two beats creating the same person at once: the second looks again.
            if (!isUniqueRace(error) || attempt === 1) throw error;
        }
    }
    return null;
}

async function resolveOnce(facts: VisitorFacts, distinctId: string | null, visitorKey: string | null): Promise<string> {
    const { siteId } = facts;
    const at = new Date(facts.at);
    const [named, keyed] = await Promise.all([
        distinctId ? prisma.analyticsVisitor.findUnique({ where: { siteId_distinctId: { siteId, distinctId } } }) : null,
        visitorKey
            ? prisma.analyticsVisitorKey.findUnique({
                  where: { siteId_visitorKey: { siteId, visitorKey } },
                  include: { visitor: true }
              })
            : null
    ]);

    // A site id that was merged into another visitor by hand is that visitor's now.
    const merged = distinctId && !named ? await mergedInto(siteId, distinctId) : null;
    const nameHolder = named ?? (merged ? await prisma.analyticsVisitor.findUnique({ where: { id: merged.id } }) : null);

    let target = nameHolder;
    const anonymous = keyed?.visitor ?? null;

    if (nameHolder && anonymous && nameHolder.id !== anonymous.id && !anonymous.distinctId) {
        // The anonymous browser is somebody the site has now named: one person.
        await mergeInto(nameHolder.id, anonymous.id, siteId);
    } else if (!nameHolder && anonymous && (!anonymous.distinctId || !distinctId)) {
        target = anonymous;
    }

    const email = facts.email ?? emailFromTraits(facts.traits);
    const known = target ? readTraits(target.traits) : {};
    const traits = mergeTraits(known, facts.traits);
    const traitsChanged = JSON.stringify(traits) !== JSON.stringify(known);

    if (!target) {
        const created = await prisma.analyticsVisitor.create({
            data: {
                siteId,
                visitorKey,
                distinctId,
                email,
                traits: JSON.stringify(traits),
                country: facts.country ?? null,
                firstSeen: at,
                lastSeen: at
            }
        });
        if (visitorKey && !keyed) await attachKey(siteId, visitorKey, created.id);
        if (visitorKey) remember(siteId, visitorKey, created.id, facts.at);
        return created.id;
    }

    await prisma.analyticsVisitor.update({
        where: { id: target.id },
        data: {
            lastSeen: at > target.lastSeen ? at : target.lastSeen,
            ...(distinctId && !target.distinctId && !merged ? { distinctId } : {}),
            ...(email ? { email } : {}),
            ...(traitsChanged ? { traits: JSON.stringify(traits) } : {}),
            ...(facts.country ? { country: facts.country } : {})
        }
    });
    if (visitorKey && !keyed) await attachKey(siteId, visitorKey, target.id);
    if (visitorKey) remember(siteId, visitorKey, target.id, facts.at);
    return target.id;
}

async function attachKey(siteId: string, visitorKey: string, visitorId: string): Promise<void> {
    await prisma.analyticsVisitorKey.upsert({
        where: { siteId_visitorKey: { siteId, visitorKey } },
        create: { siteId, visitorKey, visitorId },
        update: {}
    });
}

/** Fold an anonymous visitor into the named one: its browsers, its visits, its traits. */
async function mergeInto(keepId: string, dropId: string, siteId: string): Promise<void> {
    const [keep, drop] = await Promise.all([
        prisma.analyticsVisitor.findUnique({ where: { id: keepId } }),
        prisma.analyticsVisitor.findUnique({ where: { id: dropId } })
    ]);
    if (!keep || !drop) return;
    await prisma.$transaction([
        prisma.analyticsVisitorKey.updateMany({ where: { siteId, visitorId: dropId }, data: { visitorId: keepId } }),
        prisma.analyticsSession.updateMany({ where: { siteId, visitorId: dropId }, data: { visitorId: keepId } }),
        prisma.analyticsVisitor.update({
            where: { id: keepId },
            data: {
                firstSeen: drop.firstSeen < keep.firstSeen ? drop.firstSeen : keep.firstSeen,
                traits: JSON.stringify(mergeTraits(readTraits(drop.traits), readTraits(keep.traits))),
                ...(keep.visitorKey ? {} : { visitorKey: drop.visitorKey }),
                ...(keep.country ? {} : { country: drop.country })
            }
        }),
        prisma.analyticsVisitor.delete({ where: { id: dropId } })
    ]);
    recent.clear();
}

/** The visitors of a site that came and left without being named, past the cutoff. */
export async function pruneAnonymousVisitors(cutoff: Date): Promise<number> {
    const gone = await prisma.analyticsVisitor.deleteMany({
        where: { distinctId: null, email: null, traits: "{}", lastSeen: { lt: cutoff } }
    });
    return gone.count;
}

// --- the REST API ------------------------------------------------------------

/**
 * Name a person from a server (`POST /api/v1/analytics/identify`). Traits merge
 * into what is known. An `anonymousId` is an id the site used for them before
 * they signed in: whoever it named becomes this person, so their earlier visits
 * and traits are not lost to the new name.
 */
export async function identifyVisitor(
    siteId: string,
    request: { distinctId: string; email?: string; traits?: Record<string, string | number | boolean | null>; anonymousId?: string },
    now = Date.now()
): Promise<{ visitorId: string }> {
    const distinctId = request.distinctId.trim();
    if (request.anonymousId && request.anonymousId.trim() !== distinctId) {
        const anonymousId = request.anonymousId.trim();
        const [earlier, current] = await Promise.all([
            prisma.analyticsVisitor.findUnique({ where: { siteId_distinctId: { siteId, distinctId: anonymousId } } }),
            prisma.analyticsVisitor.findUnique({ where: { siteId_distinctId: { siteId, distinctId } } })
        ]);
        if (earlier && !current) {
            // The earlier name becomes this one; nothing else about them moves.
            await prisma.analyticsVisitor.update({ where: { id: earlier.id }, data: { distinctId } });
            await prisma.analyticsSession.updateMany({ where: { siteId, distinctId: anonymousId }, data: { distinctId } });
        } else if (earlier && current) {
            await prisma.analyticsVisitor.update({ where: { id: earlier.id }, data: { distinctId: null } });
            await mergeInto(current.id, earlier.id, siteId);
            await prisma.analyticsSession.updateMany({ where: { siteId, distinctId: anonymousId }, data: { distinctId } });
        }
    }
    const visitorId = await resolveVisitor({
        siteId,
        distinctId,
        email: request.email ?? emailFromTraits(request.traits),
        traits: request.traits ?? null,
        at: now
    });
    // `distinctId` is valid by the request schema, so a person always comes back.
    return { visitorId: visitorId! };
}

/** The synthetic visit a server-sent event rides on: one per person per day. */
function serverSessionId(siteId: string, visitorId: string, at: number): string {
    return createHash("sha256")
        .update(`api\u0000${siteId}\u0000${visitorId}\u0000${new Date(at).toISOString().slice(0, 10)}`)
        .digest("hex")
        .slice(0, 32);
}

/**
 * Record an event sent from a server (`POST /api/v1/analytics/events`). The person
 * is made if they were not known, and the event rides on their visit of the day -
 * their real one when the browser already made one, a visit marked as the API's
 * own otherwise.
 */
export async function trackVisitorEvent(
    siteId: string,
    request: { distinctId: string; name: string; props?: Record<string, string | number | boolean>; url: string; at?: number },
    now = Date.now()
): Promise<void> {
    // Never in the future, never more than a day back: a server's clock is not trusted.
    const when = Math.min(now, Math.max(request.at ?? now, now - 86_400_000));
    const { visitorId } = await identifyVisitor(siteId, { distinctId: request.distinctId }, when);
    const at = new Date(when);

    const real = await prisma.analyticsSession.findFirst({
        where: { siteId, visitorId, browser: { not: "API" }, lastSeenAt: { gte: new Date(when - 24 * 3_600_000) } },
        orderBy: { lastSeenAt: "desc" },
        select: { id: true }
    });
    let sessionId = real?.id;
    if (!sessionId) {
        sessionId = serverSessionId(siteId, visitorId, when);
        await prisma.analyticsSession.upsert({
            where: { id: sessionId },
            create: {
                id: sessionId,
                siteId,
                startedAt: at,
                lastSeenAt: at,
                views: 0,
                browser: "API",
                os: "Unknown",
                device: "unknown",
                referrerKind: "direct",
                distinctId: request.distinctId.trim(),
                visitorId
            },
            update: { lastSeenAt: at }
        });
    } else {
        await prisma.analyticsSession.update({ where: { id: sessionId }, data: { lastSeenAt: at } });
    }

    const [path] = request.url.split("?");
    const grouped = groupVisitPath(path || "/");
    await prisma.analyticsEvent.create({
        data: {
            siteId,
            sessionId,
            at,
            kind: "event",
            name: request.name,
            path: grouped,
            rawPath: grouped === path ? null : (path ?? null),
            props: request.props ? JSON.stringify(request.props) : null
        }
    });
}
