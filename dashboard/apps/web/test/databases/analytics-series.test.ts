/**
 * The arithmetic behind the Activity charts: counters into intervals, intervals
 * into points, hours into rollups. The cases that matter are the ones that would
 * otherwise draw something false - a restart, a stretch nobody sampled, a counter
 * that appears late.
 */

import { describe, expect, it } from "vitest";
import * as series from "@/lib/data/analytics/series";

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 19, 10, 0, 0);

function sample(minute: number, c: Record<string, number>, g: Record<string, number> = {}) {
    return { ts: T0 + minute * MIN, c, g };
}

describe("intervalsOf", () => {
    it("turns two readings into how far each counter advanced", () => {
        const out = series.intervalsOf([
            sample(0, { xact_commit: 100, tup_inserted: 10 }),
            sample(1, { xact_commit: 700, tup_inserted: 70 })
        ]);
        expect(out).toHaveLength(1);
        expect(out[0]?.dt).toBe(60);
        expect(out[0]?.d).toEqual({ xact_commit: 600, tup_inserted: 60 });
    });

    it("orders readings that arrive out of order", () => {
        const out = series.intervalsOf([sample(1, { a: 5 }), sample(0, { a: 1 })]);
        expect(out[0]?.d.a).toBe(4);
    });

    it("drops an interval where a counter went backwards (a restart), not a fall to zero", () => {
        const out = series.intervalsOf([
            sample(0, { a: 1000 }),
            sample(1, { a: 3 }),
            sample(2, { a: 63 })
        ]);
        expect(out).toHaveLength(1);
        expect(out[0]?.d.a).toBe(60);
    });

    it("drops an interval longer than the cadence allows, so a pause is a gap", () => {
        const out = series.intervalsOf([sample(0, { a: 1 }), sample(30, { a: 999 })]);
        expect(out).toEqual([]);
    });

    it("leaves out a counter that did not exist in the earlier reading", () => {
        const out = series.intervalsOf([sample(0, { a: 1 }), sample(1, { a: 2, read_calls: 500 })]);
        expect(out[0]?.d).toEqual({ a: 1 });
    });

    it("ignores two readings at the same instant", () => {
        expect(series.intervalsOf([sample(0, { a: 1 }), sample(0, { a: 2 })])).toEqual([]);
    });
});

describe("seriesOf", () => {
    const readings = Array.from({ length: 11 }, (_, minute) =>
        sample(
            minute,
            {
                xact_commit: minute * 600,
                xact_rollback: minute * 6,
                blks_hit: minute * 900,
                blks_read: minute * 100,
                tup_returned: minute * 3000,
                tup_fetched: minute * 3000,
                tup_inserted: minute * 60,
                read_calls: minute * 100,
                read_ms: minute * 500,
                write_calls: minute * 10,
                write_ms: minute * 200
            },
            { clients: 12, size: 1_000_000 + minute }
        )
    );
    const intervals = series.intervalsOf(readings);

    it("computes rates from summed deltas over summed seconds", () => {
        const [point] = series.seriesOf(intervals, T0, T0 + 10 * MIN, 1);
        expect(point?.commits).toBeCloseTo(10);
        expect(point?.rollbacks).toBeCloseTo(0.1);
        expect(point?.rowsRead).toBeCloseTo(100);
        expect(point?.inserted).toBeCloseTo(1);
        expect(point?.readQps).toBeCloseTo(100 / 60);
    });

    it("computes the hit rate from blocks, not from per-interval averages", () => {
        const [point] = series.seriesOf(intervals, T0, T0 + 10 * MIN, 1);
        expect(point?.hitRate).toBeCloseTo(90);
    });

    it("computes mean latency as time over statements", () => {
        const [point] = series.seriesOf(intervals, T0, T0 + 10 * MIN, 1);
        expect(point?.readMs).toBeCloseTo(5);
        expect(point?.writeMs).toBeCloseTo(20);
    });

    it("averages gauges", () => {
        const [point] = series.seriesOf(intervals, T0, T0 + 10 * MIN, 1);
        expect(point?.connections).toBe(12);
    });

    it("reduces to at most the points asked for", () => {
        const out = series.seriesOf(intervals, T0, T0 + 10 * MIN, 5);
        expect(out.length).toBeLessThanOrEqual(5);
        expect(out.length).toBeGreaterThan(1);
    });

    it("leaves a bucket nothing fell into out, so the chart shows the gap", () => {
        const sparse = series.intervalsOf([
            sample(0, { xact_commit: 0 }),
            sample(1, { xact_commit: 60 }),
            sample(40, { xact_commit: 60 }),
            sample(41, { xact_commit: 120 })
        ]);
        const out = series.seriesOf(sparse, T0, T0 + 50 * MIN, 50);
        expect(out).toHaveLength(2);
        expect(out[1]!.t - out[0]!.t).toBeGreaterThan(30 * MIN);
    });

    it("gives no hit rate and no latency when nothing was read or run", () => {
        const quiet = series.intervalsOf([
            sample(0, { blks_hit: 5, blks_read: 5, read_calls: 1, read_ms: 4 }),
            sample(1, { blks_hit: 5, blks_read: 5, read_calls: 1, read_ms: 4 })
        ]);
        const [point] = series.seriesOf(quiet, T0, T0 + 2 * MIN, 1);
        expect(point?.hitRate).toBeNull();
        expect(point?.readMs).toBeNull();
    });

    it("keeps rates null for counters that are not recorded", () => {
        const bare = series.intervalsOf([sample(0, { xact_commit: 0 }), sample(1, { xact_commit: 60 })]);
        const [point] = series.seriesOf(bare, T0, T0 + 2 * MIN, 1);
        expect(point?.commits).toBeCloseTo(1);
        expect(point?.readQps).toBeNull();
        expect(point?.tempBytes).toBeNull();
    });
});

describe("rollups", () => {
    const hourlyReadings = Array.from({ length: 125 }, (_, minute) =>
        sample(minute, { xact_commit: minute * 60 }, { size: 1000 + minute })
    );

    it("folds every complete hour and skips the one in progress", () => {
        const now = T0 + 124 * MIN;
        const hours = series.rollupHours(hourlyReadings, now);
        expect([...hours.keys()]).toEqual([T0, T0 + 3_600_000]);
    });

    it("does not count an interval twice or lose one at the boundary", () => {
        const hours = series.rollupHours(hourlyReadings, T0 + 3 * 3_600_000);
        const total = [...hours.values()].reduce((sum, hour) => sum + (hour.d.xact_commit ?? 0), 0);
        // 124 intervals of 60 commits, all inside complete hours.
        expect(total).toBe(124 * 60);
    });

    it("averages gauges and keeps the peak", () => {
        const folded = series.foldHour(series.intervalsOf(hourlyReadings.slice(0, 61)));
        expect(folded?.g.size_max).toBe(1060);
        expect(folded?.g.size).toBeCloseTo(1030.5);
        expect(folded?.dt).toBe(3600);
    });

    it("draws a rollup hour the way it draws raw readings", () => {
        const raw = series.intervalsOf(hourlyReadings.slice(0, 61));
        const folded = series.foldHour(raw);
        const viaRollup = series.seriesOf([series.intervalOfHour(T0, folded!)], T0, T0 + 3_600_000, 1);
        const viaRaw = series.seriesOf(raw, T0, T0 + 3_600_000, 1);
        expect(viaRollup[0]?.commits).toBeCloseTo(viaRaw[0]?.commits ?? -1);
    });

    it("folds nothing from nothing", () => {
        expect(series.foldHour([])).toBeNull();
    });
});

describe("totalsOf", () => {
    it("is null with no intervals", () => {
        expect(series.totalsOf([])).toBeNull();
    });
});
