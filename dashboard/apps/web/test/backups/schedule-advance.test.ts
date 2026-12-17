/**
 * A run always moves the due date forward, and nothing resumes a paused resource.
 *
 * The live bug: a failing backup left `nextDueAt` in the past, so every sweep took
 * the resource again (and notified, and blocked the dashboard for the length of a
 * failed database dump). These are the rules that stop that, as arithmetic, plus
 * the paused-stays-paused guarantee on the two paths that used to resume it.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY, dueDateFor, nextDueAfterRun, retryDelayMs, type RetentionPolicy } from "@/lib/backups/policy";

const MIN = 60 * 1000;
const daily: RetentionPolicy = { ...DEFAULT_POLICY, every: "daily" };
const now = new Date("2026-12-17T10:00:00Z");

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
        const stale = new Date("2026-09-04T10:10:00Z");
        const next = nextDueAfterRun(daily, stale, now, 1);
        expect(next?.getTime()).toBe(now.getTime() + 15 * MIN);
    });

    it("backs off further on each failure in a row", () => {
        const stale = new Date("2026-09-04T10:10:00Z");
        const one = nextDueAfterRun(daily, stale, now, 1)!.getTime();
        const three = nextDueAfterRun(daily, stale, now, 3)!.getTime();
        expect(three).toBeGreaterThan(one);
    });

    it("is the schedule's own date after a success", () => {
        const next = nextDueAfterRun(daily, now, now, 0);
        expect(next?.getTime()).toBe(now.getTime() + 24 * 60 * MIN);
    });

    it("is null when the schedule is off", () => {
        expect(nextDueAfterRun({ ...daily, every: "off" }, null, now, 2)).toBeNull();
    });
});

describe("a paused resource", () => {
    it("carries no due date, whatever ran against it", () => {
        expect(dueDateFor("paused", daily, null, now)).toBeNull();
        expect(dueDateFor("paused", daily, now, now)).toBeNull();
        expect(dueDateFor("active", daily, now, now)?.getTime()).toBe(now.getTime() + 24 * 60 * MIN);
    });

    it("is never set active by protecting something that already exists", () => {
        // protectResource, ensureOwnProtection and the failing-disk emergency copy
        // all arrive here. "active" may be written only when a row is created.
        const source = readFileSync(join(process.cwd(), "src/lib/backups/manage.ts"), "utf8");
        const body = source.slice(source.indexOf("export async function protectResource"));
        const end = body.indexOf("\nfunction defaultNameFor");
        const protect = body.slice(0, end);
        const writes = protect.match(/status: "active"/g) ?? [];
        expect(writes).toHaveLength(1);
        expect(protect).toMatch(/data: \{ ownerId, kind, selector, \.\.\.data, status: "active" \}/);
    });

    it("is not given a due date by a run's counter refresh", () => {
        const source = readFileSync(join(process.cwd(), "src/lib/backups/service.ts"), "utf8");
        expect(source).toMatch(/nextDueAt: dueDateFor\(held\?\.status/);
    });
});
