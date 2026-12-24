/**
 * Speed tests of the line: how a transfer decides it has measured enough, how
 * many bytes one test may spend, the normal a test is compared with, and when a
 * slower line is worth a notification.
 *
 * Pure, and safe to import from the browser: the service that schedules and
 * stores the tests (`speed-service.ts`, measuring with the diagnostics
 * `measureSpeed`) and the screen that draws the results decide from here.
 *
 * - A transfer grows its chunks and stops once the last `STABLE_SAMPLES`
 *   readings agree within `STABLE_TOLERANCE`, the early stop ndt7 and
 *   Cloudflare's engine use, so a steady line spends a few megabytes, not a
 *   fixed hundred. A byte cap scaled to the line's own normal and to the monthly
 *   budget, and a time cap per direction, bound the rest.
 * - The normal is the median and middle half of the last good tests, with the
 *   outliers outside 1.5 times the interquartile range left out.
 * - A signal is degraded after `consecutive` bad tests in a row and recovers only
 *   after as many good ones past a stricter line, so a reading on the edge does
 *   not flap between the two notifications.
 */

import { z } from "zod";

const MB = 1_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Readings that have to agree before a transfer stops early. */
export const STABLE_SAMPLES = 3;
/** How far apart those readings may be, as a share of the largest. */
export const STABLE_TOLERANCE = 0.15;
/** A chunk shorter than this is mostly round trip, not throughput. */
export const MIN_SAMPLE_MS = 150;
/** The first chunk: small enough not to hurt a slow line. */
export const FIRST_CHUNK_BYTES = 64 * 1024;
/** No direction transfers for longer than this, however slow the line. */
export const MAX_DIRECTION_MS = 8_000;
/** No direction transfers more than this, however fast the line. */
export const MAX_DIRECTION_BYTES = 250 * MB;
/** And never less than this, so a test still measures something. */
export const MIN_DIRECTION_BYTES = 2 * MB;
/** The cap of a direction with no normal yet. */
export const FIRST_DIRECTION_BYTES = 25 * MB;
/** Seconds of transfer at the normal speed a direction may spend. */
const SECONDS_AT_NORMAL = 4;

/** Tests the normal is drawn from, and how far back. */
export const BASELINE_TESTS = 20;
export const BASELINE_DAYS = 30;
/** Fewer good tests than this and there is no normal, so no alert either. */
export const BASELINE_MIN_TESTS = 3;
/** How long a stored test is kept. */
export const SPEED_RETENTION_DAYS = 400;
/** A scheduled test never starts this close to the last one. */
export const MIN_GAP_MS = 30 * 60 * 1000;
/** How far a scheduled run moves from its slot, either way, as a share of the slot. */
export const JITTER = 0.3;

export const SPEED_SETTINGS_KEY = "connectivity.speed.settings";
export const SPEED_STATE_KEY = "connectivity.speed.state";

export const speedSettingsSchema = z.object({
    enabled: z.boolean(),
    testsPerDay: z.number().int().min(1).max(24),
    monthlyBudgetMb: z.number().int().min(100).max(1_000_000),
    dropPct: z.number().int().min(10).max(90),
    consecutive: z.number().int().min(1).max(10),
    latencyMarginMs: z.number().int().min(5).max(2_000),
    bufferbloatMs: z.number().int().min(10).max(5_000)
});

export type SpeedSettings = z.infer<typeof speedSettingsSchema>;

export const DEFAULT_SPEED_SETTINGS: SpeedSettings = {
    enabled: true,
    testsPerDay: 4,
    monthlyBudgetMb: 3_000,
    dropPct: 50,
    consecutive: 2,
    latencyMarginMs: 50,
    bufferbloatMs: 100
};

export const SPEED_SIGNALS = ["down", "up", "latency", "bufferbloat"] as const;
export type SpeedSignal = (typeof SPEED_SIGNALS)[number];

const signalStateSchema = z.object({
    bad: z.number().int().min(0),
    good: z.number().int().min(0),
    degraded: z.boolean()
});

export type SignalState = z.infer<typeof signalStateSchema>;

export const speedStateSchema = z.object({
    nextAt: z.number().nullable(),
    signals: z.object({
        down: signalStateSchema,
        up: signalStateSchema,
        latency: signalStateSchema,
        bufferbloat: signalStateSchema
    })
});

export type SpeedState = z.infer<typeof speedStateSchema>;

const CLEAR: SignalState = { bad: 0, good: 0, degraded: false };

export const INITIAL_SPEED_STATE: SpeedState = {
    nextAt: null,
    signals: { down: CLEAR, up: CLEAR, latency: CLEAR, bufferbloat: CLEAR }
};

function parseStored<T>(value: string | null, schema: z.ZodType<T>, fallback: T): T {
    if (!value) return fallback;
    try {
        const parsed = schema.safeParse(JSON.parse(value));
        return parsed.success ? parsed.data : fallback;
    } catch {
        return fallback;
    }
}

export function parseSpeedSettings(value: string | null): SpeedSettings {
    return parseStored(value, speedSettingsSchema, DEFAULT_SPEED_SETTINGS);
}

export function parseSpeedState(value: string | null): SpeedState {
    return parseStored(value, speedStateSchema, INITIAL_SPEED_STATE);
}

/** One stored test, as the pure code reads it. */
export interface SpeedResult {
    at: number;
    ok: boolean;
    downMbps: number | null;
    upMbps: number | null;
    idleLatencyMs: number | null;
    loadedLatencyMs: number | null;
}

export function mbpsOf(bytes: number, ms: number): number {
    return ms > 0 ? (bytes * 8) / (ms / 1000) / MB : 0;
}

/** Whether the last readings agree closely enough to stop the transfer. */
export function shouldStop(
    samples: readonly number[],
    count = STABLE_SAMPLES,
    tolerance = STABLE_TOLERANCE
): boolean {
    if (samples.length < count) return false;
    const last = samples.slice(-count);
    const high = Math.max(...last);
    if (high <= 0) return false;
    return (high - Math.min(...last)) / high <= tolerance;
}

/** The speed a transfer reports: the median of its last readings. */
export function estimateOf(samples: readonly number[]): number | null {
    return median(samples.slice(-STABLE_SAMPLES));
}

export function percentile(values: readonly number[], p: number): number | null {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const index = (sorted.length - 1) * p;
    const low = Math.floor(index);
    const high = Math.ceil(index);
    const below = sorted[low] ?? 0;
    return below + ((sorted[high] ?? below) - below) * (index - low);
}

export function median(values: readonly number[]): number | null {
    return percentile(values, 0.5);
}

/** The values with the ones outside 1.5 interquartile ranges left out. */
export function trimOutliers(values: readonly number[]): number[] {
    if (values.length < 4) return [...values];
    const q1 = percentile(values, 0.25) ?? 0;
    const q3 = percentile(values, 0.75) ?? 0;
    const spread = (q3 - q1) * 1.5;
    return values.filter((value) => value >= q1 - spread && value <= q3 + spread);
}

export interface Band {
    median: number;
    low: number;
    high: number;
}

export interface SpeedBaseline {
    tests: number;
    down: Band | null;
    up: Band | null;
    latency: Band | null;
    bufferbloat: Band | null;
}

function bandOf(raw: readonly number[]): Band | null {
    const values = trimOutliers(raw);
    if (values.length < BASELINE_MIN_TESTS) return null;
    return {
        median: median(values) ?? 0,
        low: percentile(values, 0.25) ?? 0,
        high: percentile(values, 0.75) ?? 0
    };
}

export function bloatOf(result: SpeedResult): number | null {
    if (result.idleLatencyMs === null || result.loadedLatencyMs === null) return null;
    return Math.max(0, result.loadedLatencyMs - result.idleLatencyMs);
}

function numbers(values: readonly (number | null)[]): number[] {
    return values.filter((value): value is number => value !== null && Number.isFinite(value));
}

/** The line's normal from the last good tests before `now`. */
export function baselineOf(results: readonly SpeedResult[], now: number): SpeedBaseline {
    const since = now - BASELINE_DAYS * DAY_MS;
    const good = results
        .filter((result) => result.ok && result.at >= since && result.at < now)
        .sort((a, b) => b.at - a.at)
        .slice(0, BASELINE_TESTS);
    return {
        tests: good.length,
        down: bandOf(numbers(good.map((result) => result.downMbps))),
        up: bandOf(numbers(good.map((result) => result.upMbps))),
        latency: bandOf(numbers(good.map((result) => result.idleLatencyMs))),
        bufferbloat: bandOf(numbers(good.map(bloatOf)))
    };
}

export interface SpeedCaps {
    downBytes: number;
    upBytes: number;
    directionMs: number;
}

function clampBytes(bytes: number): number {
    return Math.round(Math.min(MAX_DIRECTION_BYTES, Math.max(MIN_DIRECTION_BYTES, bytes)));
}

/**
 * What one test may spend. A direction gets `SECONDS_AT_NORMAL` seconds at its
 * normal speed, never more than its share of the monthly budget spread over the
 * month's scheduled tests, inside the fixed floor and ceiling.
 */
export function capsFor(baseline: SpeedBaseline | null, settings: SpeedSettings): SpeedCaps {
    const share = (settings.monthlyBudgetMb * MB) / (settings.testsPerDay * 30) / 2;
    const cap = (band: Band | null | undefined) => {
        const byNormal = band ? (band.high * MB * SECONDS_AT_NORMAL) / 8 : FIRST_DIRECTION_BYTES;
        return clampBytes(Math.min(byNormal, share));
    };
    return { downBytes: cap(baseline?.down), upBytes: cap(baseline?.up), directionMs: MAX_DIRECTION_MS };
}

/** The most one test can transfer, for the confirmation and the budget check. */
export function expectedBytes(caps: SpeedCaps): number {
    return caps.downBytes + caps.upBytes;
}

/** The month's budget in bytes. */
export function budgetBytes(settings: SpeedSettings): number {
    return settings.monthlyBudgetMb * MB;
}

export type SkipReason = "disabled" | "notDue" | "lineDown" | "recent" | "budget" | "busy";

export interface ScheduleInput {
    now: number;
    settings: SpeedSettings;
    state: SpeedState;
    lineUp: boolean;
    lastTestAt: number | null;
    monthBytes: number;
    expected: number;
    /** The host's traffic over the last minute, or null when not measured. */
    traffic: { rxMbps: number; txMbps: number } | null;
    baseline: SpeedBaseline | null;
}

/** Above this the host is busy and a test would both disturb and misread it. */
export function busyLimits(baseline: SpeedBaseline | null): { rxMbps: number; txMbps: number } {
    return {
        rxMbps: Math.max(2, (baseline?.down?.median ?? 10) * 0.2),
        txMbps: Math.max(1, (baseline?.up?.median ?? 5) * 0.2)
    };
}

/** Whether a scheduled test runs now, or the reason it does not. */
export function scheduleDecision(input: ScheduleInput): { run: true } | { run: false; reason: SkipReason } {
    const { now, settings, state } = input;
    if (!settings.enabled) return { run: false, reason: "disabled" };
    if (state.nextAt !== null && now < state.nextAt) return { run: false, reason: "notDue" };
    if (!input.lineUp) return { run: false, reason: "lineDown" };
    if (input.lastTestAt !== null && now - input.lastTestAt < MIN_GAP_MS) {
        return { run: false, reason: "recent" };
    }
    if (input.monthBytes + input.expected > budgetBytes(settings)) {
        return { run: false, reason: "budget" };
    }
    if (input.traffic) {
        const limits = busyLimits(input.baseline);
        if (input.traffic.rxMbps > limits.rxMbps || input.traffic.txMbps > limits.txMbps) {
            return { run: false, reason: "busy" };
        }
    }
    return { run: true };
}

/** The next scheduled run: one slot of the day away, moved up to `JITTER` either way. */
export function nextRunAt(now: number, settings: SpeedSettings, random = Math.random): number {
    const slot = DAY_MS / settings.testsPerDay;
    return Math.round(now + slot * (1 + (random() * 2 - 1) * JITTER));
}

export interface SpeedEvent {
    signal: SpeedSignal;
    kind: "slow" | "back";
    value: number;
    normal: number;
}

type Verdict = "bad" | "good" | "between" | "unknown";

function verdictOf(
    signal: SpeedSignal,
    result: SpeedResult,
    baseline: SpeedBaseline,
    settings: SpeedSettings
): { verdict: Verdict; value: number; normal: number } {
    const unknown = { verdict: "unknown" as const, value: 0, normal: 0 };
    if (signal === "down" || signal === "up") {
        const value = signal === "down" ? result.downMbps : result.upMbps;
        const band = baseline[signal];
        if (value === null || !band) return unknown;
        const drop = settings.dropPct / 100;
        const recover = drop + (1 - drop) / 2;
        const verdict = value < band.median * drop ? "bad" : value >= band.median * recover ? "good" : "between";
        return { verdict, value, normal: band.median };
    }
    if (signal === "latency") {
        const value = result.idleLatencyMs;
        const band = baseline.latency;
        if (value === null || !band) return unknown;
        const margin = settings.latencyMarginMs;
        const verdict = value > band.median + margin ? "bad" : value <= band.median + margin / 2 ? "good" : "between";
        return { verdict, value, normal: band.median };
    }
    const value = bloatOf(result);
    if (value === null) return unknown;
    const limit = settings.bufferbloatMs;
    const verdict = value > limit ? "bad" : value <= limit * 0.75 ? "good" : "between";
    return { verdict, value, normal: baseline.bufferbloat?.median ?? 0 };
}

/**
 * One test moves each signal's streaks; a signal turns degraded after
 * `consecutive` bad tests and recovers after as many good ones. A failed test,
 * or a signal with no normal yet, moves nothing.
 */
export function advanceAlerts(
    signals: SpeedState["signals"],
    result: SpeedResult,
    baseline: SpeedBaseline,
    settings: SpeedSettings
): { signals: SpeedState["signals"]; events: SpeedEvent[] } {
    if (!result.ok) return { signals, events: [] };
    const next = { ...signals };
    const events: SpeedEvent[] = [];
    for (const signal of SPEED_SIGNALS) {
        const { verdict, value, normal } = verdictOf(signal, result, baseline, settings);
        if (verdict === "unknown") continue;
        const current = signals[signal];
        const bad = verdict === "bad" ? current.bad + 1 : 0;
        const good = verdict === "good" ? current.good + 1 : 0;
        let degraded = current.degraded;
        if (!degraded && bad >= settings.consecutive) {
            degraded = true;
            events.push({ signal, kind: "slow", value, normal });
        } else if (degraded && good >= settings.consecutive) {
            degraded = false;
            events.push({ signal, kind: "back", value, normal });
        }
        next[signal] = { bad, good, degraded };
    }
    return { signals: next, events };
}

/** The first moment of the UTC month `now` is in. */
export function monthStart(now: number): number {
    const date = new Date(now);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
}

/** The chunks a scheduled test steps through: it starts at `FIRST_CHUNK_BYTES`
 *  and only reaches the large ones on a line fast enough to move them. */
export const SPEED_DOWN_CHUNKS: readonly number[] = [FIRST_CHUNK_BYTES, 262_144, MB, 5 * MB, 25 * MB];
export const SPEED_UP_CHUNKS: readonly number[] = [FIRST_CHUNK_BYTES, 262_144, MB, 5 * MB, 10 * MB];

/** Below this normal a line is shared by two connections, not six: more only
 *  queue behind each other and fill its buffers. */
const SLOW_LINE_MBPS = 20;

/** Connections per direction: two until the line is known to be fast. */
export function streamsFor(baseline: SpeedBaseline | null): number {
    const down = baseline?.down?.median;
    return down !== undefined && down >= SLOW_LINE_MBPS ? 6 : 2;
}

/** One reading of the host's interface counters. */
export interface TrafficReading {
    at: number;
    rxBytes: number | null;
    txBytes: number | null;
}

/** A reading older than this says nothing about the line right now. */
export const TRAFFIC_MAX_AGE_MS = 3 * 60 * 1000;

/**
 * The host's traffic between its last two readings, or null when it cannot be
 * told: fewer than two, the latest too old, a missing counter, or a counter that
 * fell (a restart, not traffic).
 */
export function trafficOf(
    readings: readonly TrafficReading[],
    now: number
): { rxMbps: number; txMbps: number } | null {
    const [latest, previous] = [...readings].sort((a, b) => b.at - a.at);
    if (!latest || !previous || now - latest.at > TRAFFIC_MAX_AGE_MS) return null;
    const ms = latest.at - previous.at;
    if (ms <= 0) return null;
    const rate = (a: number | null, b: number | null) =>
        a === null || b === null || a < b ? null : mbpsOf(a - b, ms);
    const rxMbps = rate(latest.rxBytes, previous.rxBytes);
    const txMbps = rate(latest.txBytes, previous.txBytes);
    return rxMbps === null || txMbps === null ? null : { rxMbps, txMbps };
}
