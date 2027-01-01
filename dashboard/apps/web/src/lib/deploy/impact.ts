/**
 * What a release changed: the time just before its deploy started against the time
 * since it went live, over spans of the same length.
 */

import { percentile } from "@/lib/connectivity/speed-tests";

/** The most time looked at on each side. */
export const IMPACT_SPAN_MS = 60 * 60_000;
/** Less than this since it went live says nothing yet. */
export const IMPACT_MIN_MS = 5 * 60_000;

/** Below these a difference is chance, or too small to matter. */
const ENOUGH_REQUESTS = 20;
const ENOUGH_FAILURES = 5;
const NOTICEABLE_MS = 100;
const NOTICEABLE_MEMORY = 64 * 1024 * 1024;
const NOTICEABLE_CPU = 10;

export interface ImpactWindow {
    readonly from: number;
    readonly to: number;
}

/** The two spans to compare, or null while the release has not run for long enough.
 *  `replacedAt` is when a later release took over, for one still standing beside it. */
export function impactWindows(
    release: { readonly startedAt: number; readonly liveAt: number; readonly replacedAt?: number | null },
    now: number
): { before: ImpactWindow; after: ImpactWindow } | null {
    const to = Math.min(now, release.liveAt + IMPACT_SPAN_MS, release.replacedAt ?? Number.POSITIVE_INFINITY);
    const span = to - release.liveAt;
    if (span < IMPACT_MIN_MS) return null;
    return {
        before: { from: release.startedAt - span, to: release.startedAt },
        after: { from: release.liveAt, to }
    };
}

export interface ImpactRequest {
    readonly at: number;
    readonly status: number;
    readonly durationMs: number | null;
}

export interface ImpactReading {
    readonly at: number;
    readonly cpuPercent: number | null;
    readonly memoryBytes: number | null;
}

/** One side of the comparison. Null wherever nothing was recorded. */
export interface ImpactSide {
    readonly requests: number | null;
    readonly perMinute: number | null;
    /** Share of requests answered with a server error, 0 to 100. */
    readonly errorRate: number | null;
    readonly failures: number;
    readonly p95Ms: number | null;
    readonly cpuPercent: number | null;
    readonly memoryBytes: number | null;
}

function mean(values: readonly (number | null)[]): number | null {
    const known = values.filter((value): value is number => value !== null);
    return known.length === 0 ? null : known.reduce((sum, value) => sum + value, 0) / known.length;
}

/** `loggedFrom`: the oldest request the log still holds. What came before it is
 *  unknown rather than quiet. */
export function impactSide(
    window: ImpactWindow,
    requests: readonly ImpactRequest[],
    readings: readonly ImpactReading[],
    loggedFrom: number | null
): ImpactSide {
    const inside = (at: number) => at >= window.from && at < window.to;
    const used = readings.filter((reading) => inside(reading.at));
    const resources = {
        cpuPercent: mean(used.map((reading) => reading.cpuPercent)),
        memoryBytes: mean(used.map((reading) => reading.memoryBytes))
    };
    const covered = loggedFrom === null ? 0 : window.to - Math.max(window.from, loggedFrom);
    if (covered < IMPACT_MIN_MS)
        return { requests: null, perMinute: null, errorRate: null, failures: 0, p95Ms: null, ...resources };
    const answered = requests.filter((request) => inside(request.at));
    const failures = answered.filter((request) => request.status >= 500).length;
    return {
        requests: answered.length,
        perMinute: answered.length / (covered / 60_000),
        errorRate: answered.length === 0 ? null : (failures / answered.length) * 100,
        failures,
        p95Ms: percentile(
            answered.flatMap((request) => (request.durationMs === null ? [] : [request.durationMs])),
            0.95
        ),
        ...resources
    };
}

export const IMPACT_CONCERNS = ["errors", "slower", "memory", "cpu"] as const;
export type ImpactConcern = (typeof IMPACT_CONCERNS)[number];

/** What got worse by enough to say so. */
export function impactConcerns(before: ImpactSide, after: ImpactSide): ImpactConcern[] {
    const found: ImpactConcern[] = [];
    if (
        after.errorRate !== null &&
        (after.requests ?? 0) >= ENOUGH_REQUESTS &&
        after.failures >= ENOUGH_FAILURES &&
        after.errorRate >= 1 + 2 * (before.errorRate ?? 0)
    )
        found.push("errors");
    const comparable = (before.requests ?? 0) >= ENOUGH_REQUESTS && (after.requests ?? 0) >= ENOUGH_REQUESTS;
    if (comparable && grew(before.p95Ms, after.p95Ms, NOTICEABLE_MS)) found.push("slower");
    if (grew(before.memoryBytes, after.memoryBytes, NOTICEABLE_MEMORY)) found.push("memory");
    if (grew(before.cpuPercent, after.cpuPercent, NOTICEABLE_CPU)) found.push("cpu");
    return found;
}

/** Half as much again, and by an amount somebody would notice. */
function grew(before: number | null, after: number | null, noticeable: number): boolean {
    return before !== null && after !== null && after >= before * 1.5 && after - before >= noticeable;
}
