/**
 * Heatmaps: storing the counts a page's script sends and reading them back.
 *
 * Only counts are kept, per site, page, window size, kind and day - see
 * `analytics-heatmap-model` for the grid. A write is one statement per table that
 * adds to what is there, so two beats landing together add up instead of
 * overwriting each other. Reads are bounded: a page is at most a few thousand
 * cells, and the list of pages is a cursor walk in the database.
 */

import { prisma, Prisma } from "@polaris/db";
import type { HeatmapBeat, HeatmapViewport } from "./analytics-heatmap-model";
import { heatmapBeatSchema, heatmapCutoff, heatmapDay, heatmapPath, cellRows, pathCollected, scrollReach } from "./analytics-heatmap-model";

export { heatmapBeatSchema };

/** What a heatmap beat needs to know about the site it names. */
export interface HeatmapSite {
    readonly id: string;
    readonly rules: { readonly excludedPaths: readonly string[] };
}

/** Add one page view's counts. Returns whether anything was stored. */
export async function recordHeatmap(
    site: HeatmapSite,
    options: { readonly heatmaps: boolean; readonly heatmapPaths: readonly string[]; readonly heatmapMoves: boolean },
    beat: HeatmapBeat,
    at: number
): Promise<boolean> {
    if (!options.heatmaps) return false;
    const { raw, grouped } = heatmapPath(beat.url);
    if (!pathCollected(options.heatmapPaths, site.rules.excludedPaths, raw)) return false;

    const day = heatmapDay(at);
    const rows = cellRows(beat, options.heatmapMoves);
    const cells = rows.map(
        (row) => Prisma.sql`(${site.id}::uuid, ${grouped}, ${beat.viewport}, ${row.kind}, ${day}::date, ${row.bx}, ${row.by}, ${row.count})`
    );
    const targets = new Map<string, { tag: string; count: number }>();
    for (const [hash, tag, count] of beat.targets) {
        const held = targets.get(hash);
        targets.set(hash, { tag, count: (held?.count ?? 0) + count });
    }
    const clicks = beat.clicks.reduce((sum, [, , count]) => sum + count, 0);

    await prisma.$transaction([
        prisma.$executeRaw(Prisma.sql`
            INSERT INTO "AnalyticsHeatmapCell" ("siteId", "path", "viewport", "kind", "day", "bx", "by", "count")
            VALUES ${Prisma.join(cells)}
            ON CONFLICT ("siteId", "path", "viewport", "kind", "day", "bx", "by")
            DO UPDATE SET "count" = "AnalyticsHeatmapCell"."count" + EXCLUDED."count"`),
        ...(targets.size
            ? [
                  prisma.$executeRaw(Prisma.sql`
            INSERT INTO "AnalyticsHeatmapTarget" ("siteId", "path", "viewport", "day", "hash", "tag", "count")
            VALUES ${Prisma.join(
                [...targets].map(
                    ([hash, target]) =>
                        Prisma.sql`(${site.id}::uuid, ${grouped}, ${beat.viewport}, ${day}::date, ${hash}, ${target.tag}, ${target.count})`
                )
            )}
            ON CONFLICT ("siteId", "path", "viewport", "day", "hash")
            DO UPDATE SET "count" = "AnalyticsHeatmapTarget"."count" + EXCLUDED."count"`)
              ]
            : []),
        prisma.$executeRaw(Prisma.sql`
            INSERT INTO "AnalyticsHeatmapPage" ("siteId", "path", "viewport", "views", "clicks", "sample", "height", "lastAt")
            VALUES (${site.id}::uuid, ${grouped}, ${beat.viewport}, 1, ${clicks}, ${raw}, ${beat.height}, ${new Date(at)})
            ON CONFLICT ("siteId", "path", "viewport")
            DO UPDATE SET "views" = "AnalyticsHeatmapPage"."views" + 1,
                "clicks" = "AnalyticsHeatmapPage"."clicks" + EXCLUDED."clicks",
                "sample" = EXCLUDED."sample",
                "height" = GREATEST("AnalyticsHeatmapPage"."height", EXCLUDED."height"),
                "lastAt" = EXCLUDED."lastAt"`)
    ]);
    return true;
}

// --- reading ------------------------------------------------------------------

export interface HeatmapPageRow {
    readonly path: string;
    readonly viewport: string;
    readonly views: number;
    readonly clicks: number;
    readonly sample: string;
    readonly lastAt: string;
}

const PAGE_SIZE = 30;

/** The pages with heatmap data, most recently seen first, a page at a time. */
export async function listHeatmapPages(
    siteId: string,
    after: string | null,
    query = ""
): Promise<{ rows: HeatmapPageRow[]; next: string | null }> {
    const cursor = after ? decodeCursor(after) : null;
    const rows = await prisma.analyticsHeatmapPage.findMany({
        where: {
            siteId,
            ...(query ? { path: { contains: query, mode: "insensitive" as const } } : {}),
            ...(cursor
                ? {
                      OR: [
                          { lastAt: { lt: cursor.at } },
                          { lastAt: cursor.at, path: { gt: cursor.path } },
                          { lastAt: cursor.at, path: cursor.path, viewport: { gt: cursor.viewport } }
                      ]
                  }
                : {})
        },
        orderBy: [{ lastAt: "desc" }, { path: "asc" }, { viewport: "asc" }],
        take: PAGE_SIZE + 1,
        select: { path: true, viewport: true, views: true, clicks: true, sample: true, lastAt: true }
    });
    const page = rows.slice(0, PAGE_SIZE);
    const last = page[page.length - 1];
    return {
        rows: page.map((row) => ({ ...row, lastAt: row.lastAt.toISOString() })),
        next: rows.length > PAGE_SIZE && last ? encodeCursor(last.lastAt, last.path, last.viewport) : null
    };
}

function encodeCursor(at: Date, path: string, viewport: string): string {
    return Buffer.from(JSON.stringify([at.getTime(), path, viewport])).toString("base64url");
}

function decodeCursor(value: string): { at: Date; path: string; viewport: string } | null {
    try {
        const [at, path, viewport] = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as [number, string, string];
        if (typeof at !== "number" || typeof path !== "string" || typeof viewport !== "string") return null;
        return { at: new Date(at), path, viewport };
    } catch {
        return null;
    }
}

export interface HeatmapRead {
    /** [column, row, count] */
    readonly clicks: readonly (readonly [number, number, number])[];
    readonly moves: readonly (readonly [number, number, number])[];
    readonly targets: readonly { hash: string; tag: string; count: number }[];
    readonly reach: readonly { percent: number; views: number }[];
    readonly views: number;
    readonly height: number;
    readonly sample: string;
}

/** The ceiling on cells read for one page: a 20,000 px page is two thousand rows by a hundred columns. */
const CELL_CAP = 40_000;

/** One page's counts over the last `days` days. */
export async function readHeatmap(
    siteId: string,
    path: string,
    viewport: HeatmapViewport,
    days: number,
    now = Date.now()
): Promise<HeatmapRead | null> {
    const since = new Date(`${heatmapDay(now - (Math.min(Math.max(days, 1), 90) - 1) * 86_400_000)}T00:00:00Z`);
    const [page, cells, targets] = await Promise.all([
        prisma.analyticsHeatmapPage.findUnique({
            where: { siteId_path_viewport: { siteId, path, viewport } },
            select: { views: true, height: true, sample: true }
        }),
        prisma.analyticsHeatmapCell.groupBy({
            by: ["kind", "bx", "by"],
            where: { siteId, path, viewport, day: { gte: since } },
            _sum: { count: true },
            orderBy: { _sum: { count: "desc" } },
            take: CELL_CAP
        }),
        prisma.analyticsHeatmapTarget.groupBy({
            by: ["hash", "tag"],
            where: { siteId, path, viewport, day: { gte: since } },
            _sum: { count: true },
            orderBy: { _sum: { count: "desc" } },
            take: 20
        })
    ]);
    if (!page) return null;
    const of = (kind: string) =>
        cells.filter((cell) => cell.kind === kind).map((cell) => [cell.bx, cell.by, cell._sum.count ?? 0] as const);
    const scroll = cells.filter((cell) => cell.kind === "scroll").map((cell) => ({ bx: cell.bx, count: cell._sum.count ?? 0 }));
    const reach = scrollReach(scroll);
    return {
        clicks: of("click"),
        moves: of("move"),
        targets: targets.map((target) => ({ hash: target.hash, tag: target.tag, count: target._sum.count ?? 0 })),
        reach: reach.map(({ percent, views }) => ({ percent, views })),
        views: reach[0]?.views ?? 0,
        height: page.height,
        sample: page.sample
    };
}

/** Counts older than the retention window go, and so do pages nobody has been seen on since. */
export async function pruneHeatmaps(now = Date.now()): Promise<number> {
    const cutoff = new Date(`${heatmapCutoff(now)}T00:00:00Z`);
    const [cells, targets, pages] = await Promise.all([
        prisma.analyticsHeatmapCell.deleteMany({ where: { day: { lt: cutoff } } }),
        prisma.analyticsHeatmapTarget.deleteMany({ where: { day: { lt: cutoff } } }),
        prisma.analyticsHeatmapPage.deleteMany({ where: { lastAt: { lt: cutoff } } })
    ]);
    return cells.count + targets.count + pages.count;
}

/** Every heatmap count of a site, for a reset of its history. */
export async function resetHeatmaps(siteId: string): Promise<void> {
    await prisma.$transaction([
        prisma.analyticsHeatmapCell.deleteMany({ where: { siteId } }),
        prisma.analyticsHeatmapTarget.deleteMany({ where: { siteId } }),
        prisma.analyticsHeatmapPage.deleteMany({ where: { siteId } })
    ]);
}
