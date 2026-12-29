/**
 * Uptime arithmetic shared by the monitors and the public status pages. Pure.
 */

/** How many days of bars a page shows. */
export const HISTORY_DAYS = 90;

/** How long single results are kept before only the day's rollup is left. */
export const SAMPLE_RETENTION_MS = 24 * 60 * 60 * 1000;

/** How long daily rollups are kept: the bars plus a margin. */
export const DAY_RETENTION_DAYS = HISTORY_DAYS + 10;

export interface DayRollup {
    readonly day: string;
    readonly total: number;
    readonly up: number;
}

/** The UTC day an instant falls on, as `YYYY-MM-DD`. */
export function dayKey(at: Date): string {
    return at.toISOString().slice(0, 10);
}

/** The UTC midnight of an instant, as the `StatusDay.day` column stores it. */
export function dayStart(at: Date): Date {
    return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
}

/** Uptime over the bars as a percentage with two decimals, or null with no data. */
export function uptimePercent(rollups: readonly DayRollup[]): number | null {
    let total = 0;
    let up = 0;
    for (const row of rollups) {
        total += row.total;
        up += row.up;
    }
    if (total === 0) return null;
    return Math.floor((up / total) * 10_000) / 100;
}
