/**
 * Clean what was recorded before views were judged the way they are now.
 *
 * Two things are put right in the stored events, without deleting any of them:
 *
 * - a "page view" whose path is not a page (a manifest, an asset, an API route, a
 *   framework internal) is set apart as kind `resource`, which every report leaves
 *   out, and the session's view count is counted again;
 * - a path with an id in it is filed under the folded route (`/tasks/t/:id`) for a
 *   site that folds ids, the address as it was kept in `rawPath`.
 *
 * Walked once, oldest first, a bounded step per maintenance tick, with the position
 * kept in a setting so a restart resumes. The version in the setting's value makes a
 * change to either rule walk the history again. A prefetch that was recorded as a page
 * cannot be told apart afterwards - nothing about how it was asked for was kept - so
 * those stay; new ones are no longer recorded.
 */

import { Prisma, prisma } from "@polaris/db";
import { groupVisitPath } from "@polaris/core";
import { isPagePath } from "@/lib/analytics-page-request";
import { getSetting, setSetting } from "@/lib/setting-store";
import { pathGrouping, readTrackerOptions } from "@/lib/analytics-tracker-options";

const KEY = "analytics.regroup";
/** Bumped when a rule above changes, so the history is walked again. */
export const REGROUP_VERSION = 1;
const BATCH = 2_000;
const BATCHES_PER_PASS = 5;

interface Cursor {
    readonly version: number;
    readonly at: number;
    readonly id: string;
    /** Events newer than this were recorded under the current rules. */
    readonly until: number;
    readonly done: boolean;
}

function parse(raw: string | null): Cursor | null {
    if (!raw) return null;
    try {
        const value = JSON.parse(raw) as Partial<Cursor>;
        if (
            value.version === REGROUP_VERSION &&
            typeof value.at === "number" &&
            typeof value.id === "string" &&
            typeof value.until === "number"
        )
            return { version: value.version, at: value.at, id: value.id, until: value.until, done: value.done === true };
    } catch {
        // Unreadable: start over, which only re-checks rows that are already right.
    }
    return null;
}

/** What one stored event becomes: nothing, a resource, or a refiled path. */
export function reclassify(
    event: { kind: string; path: string; rawPath: string | null },
    grouping: { collapse: boolean; patterns: string[] }
): { kind: "resource" } | { path: string; rawPath: string } | null {
    if (event.kind !== "pageview") return null;
    const original = event.rawPath ?? event.path;
    if (!isPagePath(original)) return { kind: "resource" };
    const grouped = groupVisitPath(original, grouping);
    return grouped === event.path ? null : { path: grouped, rawPath: original };
}

interface EventRow {
    id: string;
    at: Date;
    siteId: string;
    sessionId: string;
    kind: string;
    path: string;
    rawPath: string | null;
}

export async function regroupStoredEvents(now = Date.now()): Promise<{ changed: number; done: boolean }> {
    let cursor: Cursor | null = parse(await getSetting(KEY));
    if (cursor?.done) return { changed: 0, done: true };
    if (!cursor) {
        const first = await prisma.analyticsEvent.findFirst({ orderBy: { at: "asc" }, select: { at: true } });
        cursor = {
            version: REGROUP_VERSION,
            at: first ? first.at.getTime() : now,
            id: "00000000-0000-0000-0000-000000000000",
            until: now,
            done: !first
        };
        if (cursor.done) {
            await setSetting(KEY, JSON.stringify(cursor));
            return { changed: 0, done: true };
        }
    }

    let changed = 0;
    for (let step = 0; step < BATCHES_PER_PASS; step += 1) {
        const rows: EventRow[] = await prisma.analyticsEvent.findMany({
            where: {
                kind: "pageview",
                at: { lte: new Date(cursor.until) },
                OR: [{ at: { gt: new Date(cursor.at) } }, { at: new Date(cursor.at), id: { gt: cursor.id } }]
            },
            orderBy: [{ at: "asc" }, { id: "asc" }],
            take: BATCH,
            select: { id: true, at: true, siteId: true, sessionId: true, kind: true, path: true, rawPath: true }
        });
        if (rows.length === 0) {
            cursor = { ...cursor, done: true };
            break;
        }

        const grouping = new Map<string, { collapse: boolean; patterns: string[] }>();
        const resources: string[] = [];
        const touchedSessions = new Set<string>();
        const refiled: { id: string; path: string; rawPath: string }[] = [];
        for (const row of rows) {
            let rules = grouping.get(row.siteId);
            if (!rules) {
                rules = pathGrouping(await readTrackerOptions(row.siteId));
                grouping.set(row.siteId, rules);
            }
            const next = reclassify(row, rules);
            if (!next) continue;
            if ("kind" in next) {
                resources.push(row.id);
                touchedSessions.add(row.sessionId);
            } else refiled.push({ id: row.id, ...next });
        }

        if (resources.length > 0)
            await prisma.analyticsEvent.updateMany({ where: { id: { in: resources } }, data: { kind: "resource" } });
        if (refiled.length > 0) {
            await prisma.$executeRaw(Prisma.sql`
                UPDATE "AnalyticsEvent" e SET path = m.path, "rawPath" = m."rawPath"
                FROM unnest(${refiled.map((r) => r.id)}::uuid[], ${refiled.map((r) => r.path)}::text[], ${refiled.map((r) => r.rawPath)}::text[])
                    AS m(id, path, "rawPath")
                WHERE e.id = m.id
            `);
        }
        if (touchedSessions.size > 0) {
            await prisma.$executeRaw(Prisma.sql`
                UPDATE "AnalyticsSession" s
                SET views = (SELECT count(*) FROM "AnalyticsEvent" e WHERE e."sessionId" = s.id AND e.kind = 'pageview')
                WHERE s.id IN (${Prisma.join([...touchedSessions])})
            `);
        }
        changed += resources.length + refiled.length;

        const last: EventRow = rows[rows.length - 1]!;
        cursor = { ...cursor, at: last.at.getTime(), id: last.id };
        if (rows.length < BATCH) {
            cursor = { ...cursor, done: true };
            break;
        }
    }
    await setSetting(KEY, JSON.stringify(cursor));
    return { changed, done: cursor.done };
}
