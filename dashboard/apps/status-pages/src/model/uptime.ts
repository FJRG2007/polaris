/**
 * Uptime arithmetic: one day's bar from the checks' daily rollups, a
 * component's current state from its checks' last results, and the page's from
 * its components. Pure.
 */

import { HISTORY_DAYS, dayKey, dayStart, type DayRollup } from "@polaris/core";

export type DayTone = "none" | "ok" | "degraded" | "down";
/** The states a component can be put in by hand. `degraded` is performance
 *  issues, `partial` a partial outage and `down` a major one. */
export const OVERRIDE_STATES = [
    "operational",
    "degraded",
    "partial",
    "down",
    "maintenance"
] as const;

export type ComponentState = (typeof OVERRIDE_STATES)[number] | "unknown";

/** The history windows a page can draw; runs are kept for the longest. */
export const HISTORY_WINDOWS = [30, 60, 90] as const;

export interface DayBar {
    readonly day: string;
    readonly tone: DayTone;
    /** Share of runs that were up, 0 to 1; null when nothing ran that day. */
    readonly ratio: number | null;
}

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
    const today = dayStart(now).getTime();
    const bars: DayBar[] = [];
    for (let back = days - 1; back >= 0; back--) {
        const key = dayKey(new Date(today - back * 86_400_000));
        const sum = sums.get(key);
        const ratio = sum && sum.total > 0 ? sum.up / sum.total : null;
        bars.push({ day: key, tone: dayTone(ratio), ratio });
    }
    return bars;
}

/** A component's state now: what was set by hand, else from its checks' last
 *  results and whether a maintenance window covers it. */
export function componentState(
    lastStatuses: readonly (string | null)[],
    inMaintenance: boolean,
    override: string | null = null
): ComponentState {
    const manual = OVERRIDE_STATES.find((state) => state === override);
    if (manual) return manual;
    if (inMaintenance) return "maintenance";
    const known = lastStatuses.filter((status): status is string => status !== null);
    if (known.length === 0) return "unknown";
    const down = known.filter((status) => status === "down").length;
    if (down === 0) return "operational";
    return down === known.length ? "down" : "partial";
}

const SEVERITY: Readonly<Record<ComponentState, number>> = {
    unknown: 0,
    operational: 1,
    maintenance: 2,
    degraded: 3,
    partial: 4,
    down: 5
};

/** The page's headline: its worst component. */
export function pageState(states: readonly ComponentState[]): ComponentState {
    let worst: ComponentState = "unknown";
    for (const state of states) if (SEVERITY[state] > SEVERITY[worst]) worst = state;
    return worst;
}

/** Folds one run into a day's rollup, the way the runner's upsert does. */
export function foldRun(
    day: { total: number; up: number; latencySum: number },
    ok: boolean,
    latencyMs: number | null
): { total: number; up: number; latencySum: number } {
    return {
        total: day.total + 1,
        up: day.up + (ok ? 1 : 0),
        latencySum: day.latencySum + (ok && latencyMs !== null ? latencyMs : 0)
    };
}
