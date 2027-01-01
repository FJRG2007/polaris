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

export type DayTone = "none" | "ok" | "degraded" | "down";

/** Something that ran over one or more days: an incident, or a monitor's outage. */
export interface UptimeSpan {
    readonly title: string;
    readonly status: "degraded" | "down";
    readonly from: Date;
    /** Null while it is still going on. */
    readonly to: Date | null;
}

export interface DayIncident {
    readonly title: string;
    readonly status: "degraded" | "down";
    /** Minutes of it that fell on this day. */
    readonly minutes: number;
}

export interface DayBar {
    readonly day: string;
    readonly tone: DayTone;
    /** Share of runs that were up, 0 to 1; null when nothing ran that day. */
    readonly ratio: number | null;
    readonly incidents?: readonly DayIncident[];
}

const DAY_LENGTH_MS = 86_400_000;

/** How a day reads from its share of up runs. */
export function dayTone(ratio: number | null): DayTone {
    if (ratio === null) return "none";
    if (ratio >= 0.999) return "ok";
    if (ratio >= 0.95) return "degraded";
    return "down";
}

/**
 * The last `days` bars, oldest first, ending today. Rollups of several checks on
 * the same day are summed, so a component's bar weighs each run equally.
 */
export function dayBars(rollups: readonly DayRollup[], now: Date, days = HISTORY_DAYS): DayBar[] {
    const sums = new Map<string, { total: number; up: number }>();
    for (const row of rollups) {
        const sum = sums.get(row.day) ?? { total: 0, up: 0 };
        sum.total += row.total;
        sum.up += row.up;
        sums.set(row.day, sum);
    }
    const today = Math.floor(now.getTime() / DAY_LENGTH_MS) * DAY_LENGTH_MS;
    const bars: DayBar[] = [];
    for (let back = days - 1; back >= 0; back--) {
        const key = dayKey(new Date(today - back * DAY_LENGTH_MS));
        const sum = sums.get(key);
        const ratio = sum && sum.total > 0 ? sum.up / sum.total : null;
        bars.push({ day: key, tone: dayTone(ratio), ratio });
    }
    return bars;
}

/** The bars with, on each day, what was going on and for how many of its minutes. */
export function withSpans(bars: readonly DayBar[], spans: readonly UptimeSpan[], now: Date): DayBar[] {
    return bars.map((bar) => {
        const start = Date.parse(`${bar.day}T00:00:00Z`);
        const incidents: DayIncident[] = [];
        for (const span of spans) {
            const from = Math.max(start, span.from.getTime());
            const to = Math.min(start + DAY_LENGTH_MS, (span.to ?? now).getTime());
            if (to <= from) continue;
            incidents.push({
                title: span.title,
                status: span.status,
                minutes: Math.max(1, Math.round((to - from) / 60_000))
            });
        }
        return incidents.length ? { ...bar, incidents } : bar;
    });
}
