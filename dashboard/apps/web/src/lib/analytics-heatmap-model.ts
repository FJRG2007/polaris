/**
 * What a heatmap beat may carry and how it is turned into stored counts.
 *
 * Pure, so the bounds a visitor's browser is held to can be asserted without a
 * database. The grid is the one `public/analytics-heatmap.js` adds up with: a click
 * is a whole percent of the page's width and a ten-pixel row, a pointer position a
 * coarser cell, and scroll depth a step of five percent. The server only ever keeps
 * these counts, never an event, so a heatmap holds no more about a person than the
 * number of times a spot was clicked.
 */

import { z } from "zod";
import { groupVisitPath, visitPathMatches } from "@polaris/core";

/** The click row, in pixels. */
export const CLICK_ROW = 10;
/** A pointer cell: two percent of the width by this many pixels. */
export const MOVE_ROW = 20;
export const MOVE_COLUMN = 2;
/** Scroll depth buckets are five percent each, 0 to 20. */
export const SCROLL_STEP = 5;

export const HEATMAP_VIEWPORTS = ["mobile", "tablet", "desktop"] as const;
export type HeatmapViewport = (typeof HEATMAP_VIEWPORTS)[number];

/** How long counts are kept, in days. The same horizon as the daily totals' raw rows, a little over. */
export const HEATMAP_RETENTION_DAYS = 90;

/** Per beat: the most distinct cells and targets one page view may report. */
export const HEATMAP_BEAT_LIMITS = { clicks: 400, moves: 800, targets: 80, count: 10_000 } as const;

const count = z.number().int().min(1).max(HEATMAP_BEAT_LIMITS.count);
const cell = (columns: number, rows: number) =>
    z.tuple([z.number().int().min(0).max(columns - 1), z.number().int().min(0).max(rows), count]);

export const heatmapBeatSchema = z.object({
    key: z.string().min(1).max(64),
    /** The page's path, no query. */
    url: z.string().min(1).max(500),
    viewport: z.enum(HEATMAP_VIEWPORTS),
    /** The page's height in pixels when it was left. */
    height: z.number().int().min(0).max(200_000).default(0),
    clicks: z.array(cell(100, 20_000)).max(HEATMAP_BEAT_LIMITS.clicks).default([]),
    moves: z.array(cell(50, 10_000)).max(HEATMAP_BEAT_LIMITS.moves).default([]),
    targets: z
        .array(z.tuple([z.string().regex(/^[0-9a-f]{8}$/), z.string().regex(/^[a-z0-9-]{0,16}$/), count]))
        .max(HEATMAP_BEAT_LIMITS.targets)
        .default([]),
    /** Deepest scroll, in steps of five percent. */
    scroll: z.number().int().min(0).max(100 / SCROLL_STEP).default(0)
});
export type HeatmapBeat = z.infer<typeof heatmapBeatSchema>;

/** A beat's address as the path it is filed under: no query, no hash, always rooted. */
export function heatmapPath(url: string): { raw: string; grouped: string } {
    const raw = (url.split("#")[0]?.split("?")[0] ?? "/").slice(0, 300);
    const rooted = raw.startsWith("/") ? raw : `/${raw}`;
    return { raw: rooted, grouped: groupVisitPath(rooted) };
}

/**
 * Whether a page's clicks are collected: it is on the site's list (an empty list is
 * every page) and not on the list the site never records.
 */
export function pathCollected(allowed: readonly string[], excluded: readonly string[], path: string): boolean {
    if (excluded.some((pattern) => visitPathMatches(pattern, path))) return false;
    return allowed.length === 0 || allowed.some((pattern) => visitPathMatches(pattern, path));
}

/** One stored cell, ready to be added to what is there. */
export interface HeatmapCellRow {
    readonly kind: "click" | "move" | "scroll";
    readonly bx: number;
    readonly by: number;
    readonly count: number;
}

/** A beat as the rows it adds to, with repeated cells merged. */
export function cellRows(beat: HeatmapBeat, wantMoves: boolean): HeatmapCellRow[] {
    const merged = new Map<string, HeatmapCellRow>();
    const add = (kind: HeatmapCellRow["kind"], bx: number, by: number, amount: number) => {
        const id = `${kind}:${bx}:${by}`;
        const held = merged.get(id);
        merged.set(id, { kind, bx, by, count: (held?.count ?? 0) + amount });
    };
    for (const [bx, by, amount] of beat.clicks) add("click", bx, by, amount);
    if (wantMoves) for (const [bx, by, amount] of beat.moves) add("move", bx, by, amount);
    add("scroll", beat.scroll, 0, 1);
    return [...merged.values()];
}

/** The UTC day a time falls in, as a `YYYY-MM-DD` date. */
export function heatmapDay(at: number): string {
    return new Date(at).toISOString().slice(0, 10);
}

/** The first day still kept at `now`. */
export function heatmapCutoff(now: number): string {
    return heatmapDay(now - HEATMAP_RETENTION_DAYS * 86_400_000);
}

/** How many views reached at least each scroll step, from the per-step counts. */
export function scrollReach(rows: readonly { bx: number; count: number }[]): { step: number; percent: number; views: number }[] {
    const steps = 100 / SCROLL_STEP;
    const byStep = new Array<number>(steps + 1).fill(0);
    for (const row of rows) if (row.bx >= 0 && row.bx <= steps) byStep[row.bx] = (byStep[row.bx] ?? 0) + row.count;
    const out: { step: number; percent: number; views: number }[] = [];
    let reached = 0;
    for (let step = steps; step >= 0; step--) {
        reached += byStep[step] ?? 0;
        out.push({ step, percent: step * SCROLL_STEP, views: reached });
    }
    return out.reverse();
}
