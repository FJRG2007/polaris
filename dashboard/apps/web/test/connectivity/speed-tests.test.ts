/**
 * The decisions behind the line's speed tests, with no network: when a
 * transfer has measured enough, the normal a test is compared with, the alerts
 * that must not flap, and the schedule that stays out of a busy or spent line.
 */

import { describe, expect, it } from "vitest";
import * as speed from "@/lib/connectivity/speed-tests";

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 8, 12);
const MB = 1_000_000;

function result(overrides: Partial<speed.SpeedResult> = {}): speed.SpeedResult {
    return {
        at: NOW - HOUR,
        ok: true,
        downMbps: 100,
        upMbps: 20,
        idleLatencyMs: 20,
        loadedLatencyMs: 40,
        ...overrides
    };
}

function history(count: number, overrides: Partial<speed.SpeedResult> = {}): speed.SpeedResult[] {
    return Array.from({ length: count }, (_, index) => result({ at: NOW - (index + 1) * HOUR, ...overrides }));
}

describe("shouldStop", () => {
    it("waits for enough readings", () => {
        expect(speed.shouldStop([100, 100])).toBe(false);
    });

    it("stops once the last readings agree", () => {
        expect(speed.shouldStop([10, 40, 95, 100, 98])).toBe(true);
    });

    it("keeps going while the speed is still climbing", () => {
        expect(speed.shouldStop([10, 40, 80])).toBe(false);
    });

    it("reports the median of the last readings", () => {
        expect(speed.estimateOf([5, 90, 100, 95])).toBe(95);
        expect(speed.estimateOf([])).toBeNull();
    });
});

describe("baselineOf", () => {
    it("has no normal from too few tests", () => {
        expect(speed.baselineOf(history(2), NOW).down).toBeNull();
    });

    it("leaves an outlier out of the normal", () => {
        const tests = [...history(6), result({ at: NOW - 7 * HOUR, downMbps: 5 })];
        const baseline = speed.baselineOf(tests, NOW);
        expect(baseline.down?.median).toBe(100);
        expect(baseline.down?.low).toBe(100);
    });

    it("ignores failed, future and old tests", () => {
        const tests = [
            ...history(3),
            result({ at: NOW - HOUR, ok: false, downMbps: 1 }),
            result({ at: NOW + HOUR, downMbps: 1 }),
            result({ at: NOW - 40 * 24 * HOUR, downMbps: 1 })
        ];
        const baseline = speed.baselineOf(tests, NOW);
        expect(baseline.tests).toBe(3);
        expect(baseline.down?.median).toBe(100);
    });

    it("reads bufferbloat as loaded latency over idle", () => {
        expect(speed.baselineOf(history(3), NOW).bufferbloat?.median).toBe(20);
    });
});

describe("capsFor", () => {
    it("starts with a modest cap when there is no normal", () => {
        const roomy = { ...speed.DEFAULT_SPEED_SETTINGS, monthlyBudgetMb: 100_000 };
        expect(speed.capsFor(null, roomy).downBytes).toBe(speed.FIRST_DIRECTION_BYTES);
        expect(speed.capsFor(null, speed.DEFAULT_SPEED_SETTINGS).downBytes).toBe(12_500_000);
    });

    it("scales to the line's normal and keeps a slow line cheap", () => {
        const slow = speed.baselineOf(history(5, { downMbps: 2, upMbps: 1 }), NOW);
        const caps = speed.capsFor(slow, speed.DEFAULT_SPEED_SETTINGS);
        expect(caps.downBytes).toBe(speed.MIN_DIRECTION_BYTES);
        expect(caps.upBytes).toBe(speed.MIN_DIRECTION_BYTES);
    });

    it("never spends more than the budget's share of a test", () => {
        const fast = speed.baselineOf(history(5, { downMbps: 1000, upMbps: 1000 }), NOW);
        const caps = speed.capsFor(fast, speed.DEFAULT_SPEED_SETTINGS);
        expect(caps.downBytes).toBe(Math.round((3000 * MB) / (4 * 30) / 2));
        expect(speed.expectedBytes(caps)).toBeLessThanOrEqual((3000 * MB) / (4 * 30));
    });
});

describe("advanceAlerts", () => {
    const settings = speed.DEFAULT_SPEED_SETTINGS;
    const baseline = speed.baselineOf(history(10), NOW);
    let signals = speed.INITIAL_SPEED_STATE.signals;

    function feed(overrides: Partial<speed.SpeedResult>) {
        const next = speed.advanceAlerts(signals, result({ at: NOW, ...overrides }), baseline, settings);
        signals = next.signals;
        return next.events;
    }

    it("alerts once after two slow tests in a row, then recovers once", () => {
        signals = speed.INITIAL_SPEED_STATE.signals;
        expect(feed({ downMbps: 30 })).toEqual([]);
        expect(feed({ downMbps: 30 })).toEqual([{ signal: "down", kind: "slow", value: 30, normal: 100 }]);
        expect(feed({ downMbps: 30 })).toEqual([]);
        expect(feed({ downMbps: 95 })).toEqual([]);
        expect(feed({ downMbps: 95 })).toEqual([{ signal: "down", kind: "back", value: 95, normal: 100 }]);
    });

    it("does not flap on a line hovering at the threshold", () => {
        signals = speed.INITIAL_SPEED_STATE.signals;
        const events = [30, 55, 30, 55, 30, 55].flatMap((downMbps) => feed({ downMbps }));
        expect(events).toEqual([]);
    });

    it("does not recover on a reading between the two lines", () => {
        signals = speed.INITIAL_SPEED_STATE.signals;
        feed({ downMbps: 30 });
        feed({ downMbps: 30 });
        expect([60, 60, 60].flatMap((downMbps) => feed({ downMbps }))).toEqual([]);
        expect(signals.down.degraded).toBe(true);
    });

    it("alerts on latency above the normal plus the margin", () => {
        signals = speed.INITIAL_SPEED_STATE.signals;
        feed({ idleLatencyMs: 90, loadedLatencyMs: 110 });
        const events = feed({ idleLatencyMs: 90, loadedLatencyMs: 110 });
        expect(events.map((event) => event.signal)).toEqual(["latency"]);
    });

    it("alerts on bufferbloat", () => {
        signals = speed.INITIAL_SPEED_STATE.signals;
        feed({ loadedLatencyMs: 200 });
        expect(feed({ loadedLatencyMs: 200 }).map((event) => event.signal)).toEqual(["bufferbloat"]);
    });

    it("ignores a failed test", () => {
        signals = speed.INITIAL_SPEED_STATE.signals;
        feed({ downMbps: 30 });
        feed({ ok: false, downMbps: null });
        expect(signals.down.bad).toBe(1);
    });
});

describe("scheduleDecision", () => {
    const base: speed.ScheduleInput = {
        now: NOW,
        settings: speed.DEFAULT_SPEED_SETTINGS,
        state: speed.INITIAL_SPEED_STATE,
        lineUp: true,
        lastTestAt: NOW - 6 * HOUR,
        monthBytes: 0,
        expected: 50 * MB,
        traffic: { rxMbps: 0.5, txMbps: 0.1 },
        baseline: null
    };

    it("runs when due on an idle line", () => {
        expect(speed.scheduleDecision(base)).toEqual({ run: true });
    });

    it.each([
        ["disabled", { settings: { ...speed.DEFAULT_SPEED_SETTINGS, enabled: false } }],
        ["notDue", { state: { ...speed.INITIAL_SPEED_STATE, nextAt: NOW + HOUR } }],
        ["lineDown", { lineUp: false }],
        ["recent", { lastTestAt: NOW - 5 * 60 * 1000 }],
        ["budget", { monthBytes: 2_990 * MB }],
        ["busy", { traffic: { rxMbps: 40, txMbps: 0 } }],
        ["busy", { traffic: { rxMbps: 0, txMbps: 8 } }]
    ] as const)("skips: %s", (reason, overrides) => {
        expect(speed.scheduleDecision({ ...base, ...overrides })).toEqual({ run: false, reason });
    });

    it("scales the busy line to the normal", () => {
        const baseline = speed.baselineOf(history(5, { downMbps: 1000 }), NOW);
        expect(speed.scheduleDecision({ ...base, baseline, traffic: { rxMbps: 40, txMbps: 0 } })).toEqual({ run: true });
    });

    it("spreads runs over the day with jitter", () => {
        const slot = (24 * HOUR) / 4;
        expect(speed.nextRunAt(NOW, speed.DEFAULT_SPEED_SETTINGS, () => 0)).toBe(NOW + slot * 0.7);
        expect(speed.nextRunAt(NOW, speed.DEFAULT_SPEED_SETTINGS, () => 1)).toBe(NOW + slot * 1.3);
    });
});

describe("stored values", () => {
    it("falls back to the defaults on a missing or broken value", () => {
        expect(speed.parseSpeedSettings(null)).toEqual(speed.DEFAULT_SPEED_SETTINGS);
        expect(speed.parseSpeedSettings("{")).toEqual(speed.DEFAULT_SPEED_SETTINGS);
        expect(speed.parseSpeedState(JSON.stringify({ nextAt: "x" }))).toEqual(speed.INITIAL_SPEED_STATE);
    });
});

describe("load on the line", () => {
    it("uses two connections until the line is known to be fast", () => {
        expect(speed.streamsFor(null)).toBe(2);
        expect(speed.streamsFor(speed.baselineOf(history(5, { downMbps: 10 }), NOW))).toBe(2);
        expect(speed.streamsFor(speed.baselineOf(history(5, { downMbps: 200 }), NOW))).toBe(6);
    });

    it("reads the host's traffic from its last two readings", () => {
        const readings = [
            { at: NOW - 60_000, rxBytes: 0, txBytes: 0 },
            { at: NOW, rxBytes: 75 * MB, txBytes: 7.5 * MB }
        ];
        expect(speed.trafficOf(readings, NOW)).toEqual({ rxMbps: 10, txMbps: 1 });
    });

    it("cannot tell the traffic from stale, missing or reset counters", () => {
        const at = (ms: number, rx: number | null) => ({ at: ms, rxBytes: rx, txBytes: 0 });
        expect(speed.trafficOf([at(NOW, 10)], NOW)).toBeNull();
        expect(speed.trafficOf([at(NOW - 60_000, 0), at(NOW, 10)], NOW + speed.TRAFFIC_MAX_AGE_MS + 1)).toBeNull();
        expect(speed.trafficOf([at(NOW - 60_000, 0), at(NOW, null)], NOW)).toBeNull();
        expect(speed.trafficOf([at(NOW - 60_000, 100), at(NOW, 10)], NOW)).toBeNull();
    });

    it("counts the monthly budget in decimal megabytes", () => {
        expect(speed.budgetBytes(speed.DEFAULT_SPEED_SETTINGS)).toBe(speed.DEFAULT_SPEED_SETTINGS.monthlyBudgetMb * MB);
    });
});
