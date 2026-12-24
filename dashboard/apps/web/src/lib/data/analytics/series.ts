/**
 * The arithmetic behind the Activity charts, kept apart from the database so it
 * can be tested without one.
 *
 * What the engine keeps is cumulative: `pg_stat_database` says how many rows were
 * ever inserted, not how many a minute. A sample is therefore the counters as
 * they stood, and everything a chart draws is a difference between two of them.
 * A pair of samples becomes an **interval** (how many seconds it spans and how
 * far each counter advanced), and intervals are what get summed into a bucket, a
 * rollup hour or a point on a chart. Summing deltas and dividing by summed
 * seconds is what makes a coarse point the true average of the fine ones under it
 * rather than an average of averages.
 *
 * A counter that went backwards is a server that restarted or had its statistics
 * reset. That interval is dropped, never drawn as a fall to zero or as traffic.
 * An interval much longer than the sampling cadence means nobody was sampling:
 * averaging three hours of silence into one point would invent a flat line, so it
 * is dropped as well and the chart shows the gap.
 *
 * Pure: no clock, no database.
 */

/** One reading as stored: the counters as they stood and the gauges as they were. */
export interface RawSample {
    /** Epoch milliseconds. */
    readonly ts: number;
    readonly c: Readonly<Record<string, number>>;
    readonly g: Readonly<Record<string, number>>;
}

/** How far every counter advanced over a span of time. */
export interface Interval {
    /** Epoch milliseconds of the later reading. */
    readonly t: number;
    /** Seconds the interval covers. */
    readonly dt: number;
    readonly d: Readonly<Record<string, number>>;
    readonly g: Readonly<Record<string, number>>;
}

/** An hour kept for later: the intervals inside it already summed. */
export interface HourRollup {
    /** Seconds actually covered by readings, which is less than 3600 when sampling paused. */
    readonly dt: number;
    readonly d: Readonly<Record<string, number>>;
    /** Gauges averaged over the hour; `*_max` keys hold the peak. */
    readonly g: Readonly<Record<string, number>>;
}

/** Longest gap between two readings that is still treated as one interval. */
export const MAX_GAP_SECONDS = 600;

/** Chart ranges and where each one is read from. */
export const RANGES = {
    "1h": { ms: 3_600_000, source: "raw" },
    "6h": { ms: 21_600_000, source: "raw" },
    "24h": { ms: 86_400_000, source: "raw" },
    "7d": { ms: 604_800_000, source: "hour" },
    "30d": { ms: 2_592_000_000, source: "hour" }
} as const;

export type RangeKey = keyof typeof RANGES;

export const RANGE_KEYS = Object.keys(RANGES) as RangeKey[];

/** The most points one chart is given. Past this a line is a smear. */
export const MAX_POINTS = 180;

/**
 * The intervals between consecutive readings.
 *
 * Counters are compared by key, so a counter that appears later (statement
 * timings once an extension is turned on) is simply absent from the earlier
 * intervals instead of being treated as having started from zero.
 */
export function intervalsOf(samples: readonly RawSample[]): Interval[] {
    const sorted = [...samples].sort((a, b) => a.ts - b.ts);
    const out: Interval[] = [];
    for (let index = 1; index < sorted.length; index += 1) {
        const before = sorted[index - 1] as RawSample;
        const after = sorted[index] as RawSample;
        const dt = (after.ts - before.ts) / 1000;
        if (dt <= 0 || dt > MAX_GAP_SECONDS) continue;
        const d: Record<string, number> = {};
        let reset = false;
        for (const [key, value] of Object.entries(after.c)) {
            const previous = before.c[key];
            if (previous === undefined) continue;
            const delta = value - previous;
            if (delta < 0) {
                reset = true;
                break;
            }
            d[key] = delta;
        }
        if (reset) continue;
        out.push({ t: after.ts, dt, d, g: after.g });
    }
    return out;
}

/** Hours rolled up from the intervals inside them. */
export function foldHour(intervals: readonly Interval[]): HourRollup | null {
    if (intervals.length === 0) return null;
    const d: Record<string, number> = {};
    const gaugeSums: Record<string, { sum: number; n: number; max: number }> = {};
    let dt = 0;
    for (const interval of intervals) {
        dt += interval.dt;
        for (const [key, value] of Object.entries(interval.d)) d[key] = (d[key] ?? 0) + value;
        for (const [key, value] of Object.entries(interval.g)) {
            const seen = gaugeSums[key] ?? { sum: 0, n: 0, max: -Infinity };
            seen.sum += value;
            seen.n += 1;
            seen.max = Math.max(seen.max, value);
            gaugeSums[key] = seen;
        }
    }
    const g: Record<string, number> = {};
    for (const [key, seen] of Object.entries(gaugeSums)) {
        g[key] = seen.sum / seen.n;
        g[`${key}_max`] = seen.max;
    }
    return { dt, d, g };
}

/** A rollup hour back as an interval, so one code path draws both resolutions. */
export function intervalOfHour(bucketStart: number, rollup: HourRollup): Interval {
    return { t: bucketStart + 3_600_000, dt: rollup.dt, d: rollup.d, g: rollup.g };
}

/** One chart point: every series the screen draws, at one moment. */
export interface SeriesPoint {
    readonly t: number;
    /** Transactions a second. */
    readonly commits: number | null;
    readonly rollbacks: number | null;
    /** Rows a second the planner returned or fetched (reads). */
    readonly rowsRead: number | null;
    readonly inserted: number | null;
    readonly updated: number | null;
    readonly deleted: number | null;
    /** Percent of block reads served from memory. */
    readonly hitRate: number | null;
    readonly tempBytes: number | null;
    readonly deadlocks: number | null;
    /** Read and write statements a second, where statement statistics exist. */
    readonly readQps: number | null;
    readonly writeQps: number | null;
    /** Mean milliseconds a read and a write statement took. */
    readonly readMs: number | null;
    readonly writeMs: number | null;
    readonly connections: number | null;
    readonly size: number | null;
}

const rate = (sum: Record<string, number>, key: string, seconds: number): number | null =>
    key in sum && seconds > 0 ? (sum[key] as number) / seconds : null;

/** Mean latency: milliseconds spent over statements run, null when none ran. */
const meanMs = (sum: Record<string, number>, ms: string, calls: string): number | null => {
    const n = sum[calls];
    return n !== undefined && n > 0 && sum[ms] !== undefined ? (sum[ms] as number) / n : null;
};

function pointOf(t: number, group: readonly Interval[]): SeriesPoint {
    const sum: Record<string, number> = {};
    let seconds = 0;
    for (const interval of group) {
        seconds += interval.dt;
        for (const [key, value] of Object.entries(interval.d)) sum[key] = (sum[key] ?? 0) + value;
    }
    const gauge = (key: string): number | null => {
        const values = group.map((interval) => interval.g[key]).filter((v) => v !== undefined);
        return values.length === 0
            ? null
            : (values as number[]).reduce((a, b) => a + b, 0) / values.length;
    };
    const hits = sum.blks_hit;
    const reads = sum.blks_read;
    const blocks = (hits ?? 0) + (reads ?? 0);
    const rowsRead =
        sum.tup_returned === undefined && sum.tup_fetched === undefined
            ? null
            : ((sum.tup_returned ?? 0) + (sum.tup_fetched ?? 0)) / Math.max(seconds, 1e-9);
    return {
        t,
        commits: rate(sum, "xact_commit", seconds),
        rollbacks: rate(sum, "xact_rollback", seconds),
        rowsRead,
        inserted: rate(sum, "tup_inserted", seconds),
        updated: rate(sum, "tup_updated", seconds),
        deleted: rate(sum, "tup_deleted", seconds),
        // Nothing read in the span means no rate, not a perfect one.
        hitRate: hits === undefined || blocks <= 0 ? null : (hits / blocks) * 100,
        tempBytes: rate(sum, "temp_bytes", seconds),
        deadlocks: sum.deadlocks ?? null,
        readQps: rate(sum, "read_calls", seconds),
        writeQps: rate(sum, "write_calls", seconds),
        readMs: meanMs(sum, "read_ms", "read_calls"),
        writeMs: meanMs(sum, "write_ms", "write_calls"),
        connections: gauge("clients"),
        size: gauge("size")
    };
}

/**
 * Intervals reduced to at most `maxPoints` points across `[from, to]`.
 *
 * Buckets are aligned to the window, not to the data, so a chart of the same
 * range keeps its points where they were when it is read again a minute later.
 * A bucket nothing fell into is a gap (all-null), which is what lets the chart
 * show that sampling was off rather than draw through it.
 */
export function seriesOf(
    intervals: readonly Interval[],
    from: number,
    to: number,
    maxPoints = MAX_POINTS
): SeriesPoint[] {
    const span = Math.max(1, to - from);
    const width = span / Math.max(1, maxPoints);
    const buckets = new Map<number, Interval[]>();
    for (const interval of intervals) {
        if (interval.t < from || interval.t > to) continue;
        const index = Math.min(maxPoints - 1, Math.floor((interval.t - from) / width));
        const group = buckets.get(index) ?? [];
        group.push(interval);
        buckets.set(index, group);
    }
    return [...buckets.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([index, group]) => pointOf(Math.round(from + (index + 1) * width), group));
}

/** The totals over a whole range, for the headline figures above the charts. */
export function totalsOf(intervals: readonly Interval[]): SeriesPoint | null {
    if (intervals.length === 0) return null;
    return pointOf(intervals[intervals.length - 1]?.t ?? 0, intervals);
}

/** Where the latest gauges stood, for readings that are not rates. */
export function latestGauges(samples: readonly RawSample[]): Record<string, number> {
    let latest: RawSample | null = null;
    for (const sample of samples) if (!latest || sample.ts > latest.ts) latest = sample;
    return latest ? { ...latest.g } : {};
}

const HOUR_MS = 3_600_000;

/**
 * Whole hours folded from raw readings.
 *
 * Only hours that ended before `now` are returned: the hour in progress is still
 * changing, and a rollup written for it would have to be rewritten every minute.
 * Each interval belongs to the hour its later reading falls in, so no interval is
 * counted twice or dropped at a boundary. Keyed by the hour's start in epoch ms.
 */
export function rollupHours(samples: readonly RawSample[], now: number): Map<number, HourRollup> {
    const byHour = new Map<number, Interval[]>();
    for (const interval of intervalsOf(samples)) {
        const start = Math.floor(interval.t / HOUR_MS) * HOUR_MS;
        if (start + HOUR_MS > now) continue;
        const group = byHour.get(start) ?? [];
        group.push(interval);
        byHour.set(start, group);
    }
    const out = new Map<number, HourRollup>();
    for (const [start, group] of byHour) {
        const folded = foldHour(group);
        if (folded) out.set(start, folded);
    }
    return out;
}
