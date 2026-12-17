/**
 * A run always moves the due date forward.
 *
 * The live bug: a failing backup left `nextDueAt` in the past, so every sweep took
 * the resource again (and notified, and blocked the dashboard for the length of a
 * failed database dump). These are the rules that stop that, as arithmetic; the
 * engine that applies them is run in `run-and-delete.test.ts`.
 */

import { describe, expect, it } from "vitest";
import {
    DEFAULT_POLICY,
    dueDateFor,
    nextDueAfterRun,
    retryDelayMs,
    type RetentionPolicy
} from "@/lib/backups/policy";

const MIN = 60 * 1000;
const daily: RetentionPolicy = { ...DEFAULT_POLICY, every: "daily" };
const now = new Date("2026-12-17T10:00:00Z");
const stale = new Date("2026-09-04T10:10:00Z");

describe("the retry delay", () => {
    it("starts at fifteen minutes and doubles", () => {
        expect(retryDelayMs(daily, 1)).toBe(15 * MIN);
        expect(retryDelayMs(daily, 2)).toBe(30 * MIN);
        expect(retryDelayMs(daily, 3)).toBe(60 * MIN);
    });

    it("never exceeds a day or the schedule's own interval", () => {
        expect(retryDelayMs(daily, 50)).toBe(24 * 60 * MIN);
        expect(retryDelayMs({ ...daily, every: "hourly" }, 50)).toBe(60 * MIN);
    });
});

describe("the due date after a run", () => {
    it("is in the future after a failure that left the newest copy months old", () => {
        const next = nextDueAfterRun(daily, stale, now, { count: 1, last: now });
        expect(next?.getTime()).toBe(now.getTime() + 15 * MIN);
    });

    it("backs off further on each failure in a row", () => {
        const one = nextDueAfterRun(daily, stale, now, { count: 1, last: now })!.getTime();
        const three = nextDueAfterRun(daily, stale, now, { count: 3, last: now })!.getTime();
        expect(three).toBeGreaterThan(one);
    });

    it("counts the wait from the failure, so working it out again does not extend it", () => {
        const last = new Date(now.getTime() - 10 * MIN);
        const next = nextDueAfterRun(daily, stale, now, { count: 1, last });
        expect(next?.getTime()).toBe(now.getTime() + 5 * MIN);
    });

    it("is never in the past, however old the failure", () => {
        const next = nextDueAfterRun(daily, stale, now, { count: 1, last: stale });
        expect(next?.getTime()).toBeGreaterThan(now.getTime());
    });

    it("is the schedule's own date after a success", () => {
        const next = nextDueAfterRun(daily, now, now);
        expect(next?.getTime()).toBe(now.getTime() + 24 * 60 * MIN);
    });

    it("is null when the schedule is off", () => {
        const off: RetentionPolicy = { ...daily, every: "off" };
        expect(nextDueAfterRun(off, null, now, { count: 2, last: now })).toBeNull();
    });
});

describe("a paused resource", () => {
    it("carries no due date, whatever ran against it", () => {
        expect(dueDateFor("paused", daily, null, now)).toBeNull();
        expect(dueDateFor("paused", daily, now, now)).toBeNull();
        expect(dueDateFor("active", daily, now, now)?.getTime()).toBe(
            now.getTime() + 24 * 60 * MIN
        );
    });
});
