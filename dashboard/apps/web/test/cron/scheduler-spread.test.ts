/**
 * Jobs due on the same tick no longer start on the same instant (BUG-0173), and
 * the spread does not cost a job its cadence: the wait before a start is not
 * counted as time the job spent, so a minute job spread to the far end of its
 * bound still runs every minute.
 *
 * Its own file because the schedule starts once per process.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The far end of every spread.
vi.spyOn(Math, "random").mockReturnValue(0.999);

const { started } = vi.hoisted(() => ({ started: [] as { key: string; at: number }[] }));

vi.mock("../../src/lib/cron/jobs", () => {
    const jobs = [
        { key: "minute", everyMs: 60_000, leaseMs: null, run: async () => "minute" },
        { key: "ten", everyMs: 10 * 60_000, leaseMs: null, run: async () => "ten" }
    ];
    return {
        runJobBody: async (job: { key: string; run: () => Promise<unknown> }) => {
            started.push({ key: job.key, at: Date.now() });
            await new Promise((resolve) => setTimeout(resolve, 5_000));
            return job.run();
        },
        SCHEDULED_JOBS: jobs,
        scheduledJobs: () => jobs
    };
});

const { startScheduledWork } = await import("../../src/lib/cron/scheduler");

describe("the spread on the tick", () => {
    let zero = 0;

    beforeAll(() => {
        vi.useFakeTimers();
        zero = Date.now();
        startScheduledWork();
    });

    afterAll(() => {
        vi.useRealTimers();
    });

    it("starts each job inside its own bound after the first pass", async () => {
        await vi.advanceTimersByTimeAsync(45_000 + 25_000);
        const minute = started.find((entry) => entry.key === "minute");
        const ten = started.find((entry) => entry.key === "ten");
        // A quarter of a minute for the minute job; twenty seconds for the other.
        expect((minute?.at ?? 0) - zero).toBeGreaterThanOrEqual(45_000 + 14_000);
        expect((minute?.at ?? 0) - zero).toBeLessThan(45_000 + 15_000);
        expect((ten?.at ?? 0) - zero).toBeGreaterThanOrEqual(45_000 + 19_000);
        expect((ten?.at ?? 0) - zero).toBeLessThan(45_000 + 20_000);
    });

    it("still runs a minute job every minute", async () => {
        const before = started.filter((entry) => entry.key === "minute").length;
        // Five ticks, and the spread after the last of them.
        await vi.advanceTimersByTimeAsync(5 * 60_000 + 15_000);
        expect(started.filter((entry) => entry.key === "minute").length).toBe(before + 5);
    });
});
