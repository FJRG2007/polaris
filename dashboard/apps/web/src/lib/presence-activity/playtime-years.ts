/**
 * What one game's running total says about a single year.
 *
 * Playtime is one total per game that never restarts, so a year's share is the
 * total at its end less the total at the end of the one before. `closings` holds
 * those: a year to what the total was when it ended, written by the first report
 * of a later year (`addPlaytime`). Years are UTC, as they are there.
 */

import { z } from "zod";

export interface PlaytimeTotal {
    readonly seconds: number;
    readonly createdAt: Date;
    readonly lastReportAt: Date;
    /** As stored: a year to its closing total. */
    readonly closings: unknown;
}

const closingsSchema = z.record(z.string(), z.number()).catch({});

/** The total when `year` ended, or null when it was running and nobody noted it. */
function totalAtEndOf(row: PlaytimeTotal, year: number): number | null {
    if (row.lastReportAt.getUTCFullYear() <= year) return row.seconds;
    const closings = closingsSchema.parse(row.closings);
    const last = Math.max(
        ...Object.keys(closings)
            .map(Number)
            .filter((closed) => closed <= year)
    );
    if (Number.isFinite(last)) return closings[last] ?? null;
    return row.createdAt.getUTCFullYear() > year ? 0 : null;
}

/** Seconds played in `year`; none when what came before it is not known. */
export function secondsInYear(row: PlaytimeTotal, year: number): number {
    const before = totalAtEndOf(row, year - 1);
    if (before === null) return 0;
    return Math.max(0, (totalAtEndOf(row, year) ?? row.seconds) - before);
}

/** The closing totals of the one row these are folded into. */
export function foldClosings(rows: readonly PlaytimeTotal[]): Record<string, number> {
    const lastYears = rows.map((row) => row.lastReportAt.getUTCFullYear());
    const newest = Math.max(...lastYears);
    const years = new Set([
        ...rows.flatMap((row) => Object.keys(closingsSchema.parse(row.closings)).map(Number)),
        ...lastYears.filter((year) => year < newest)
    ]);
    const folded: Record<string, number> = {};
    for (const year of years) {
        const totals = rows.map((row) => totalAtEndOf(row, year));
        if (totals.some((total) => total === null)) continue;
        folded[year] = totals.reduce<number>((sum, total) => sum + (total ?? 0), 0);
    }
    return folded;
}
