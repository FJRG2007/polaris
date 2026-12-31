/**
 * Uptime arithmetic (the day bars are core's): a
 * component's current state from its checks' last results, and the page's from
 * its components. Pure.
 */

export { dayBars, dayTone, type DayBar, type DayTone } from "@polaris/core";

export type ComponentState = "operational" | "degraded" | "down" | "maintenance" | "unknown";

export interface DayBar {
    readonly day: string;
    readonly tone: DayTone;
    /** Share of runs that were up, 0 to 1; null when nothing ran that day. */
    readonly ratio: number | null;
}

/** A component's state now, from its checks' last results and whether a
 *  maintenance window covers it. */
export function componentState(
    lastStatuses: readonly (string | null)[],
    inMaintenance: boolean
): ComponentState {
    if (inMaintenance) return "maintenance";
    const known = lastStatuses.filter((status): status is string => status !== null);
    if (known.length === 0) return "unknown";
    const down = known.filter((status) => status === "down").length;
    if (down === 0) return "operational";
    return down === known.length ? "down" : "degraded";
}

const SEVERITY: Readonly<Record<ComponentState, number>> = {
    unknown: 0,
    operational: 1,
    maintenance: 2,
    degraded: 3,
    down: 4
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
