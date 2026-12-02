/**
 * What keeps one stuck pass from becoming a pile of them (BUG-0173).
 *
 * On 2026-11-30 seven game passes waited on one game server that never
 * answered. Thirty minutes in, the scheduler started a second copy of each beside
 * the first, every thirty minutes after that, all on the same tick. Pinned here:
 * a pass that overruns is aborted - its signal fires and the line logged names
 * the step it was on - and no second copy starts while the aborted one is still
 * winding down; starts are spread within their bound; and only a few heavy passes
 * run at once.
 *
 * Its own file because the schedule starts once per process.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const { gates, seen } = vi.hoisted(() => ({
    gates: new Map<string, () => Promise<unknown>>(),
    seen: [] as { key: string; signal: AbortSignal | undefined }[]
}));

vi.mock("../../src/lib/cron/jobs", async () => {
    const { currentPass } = await import("../../src/lib/cron/job-context");
    const body = (key: string) => async () => {
        const pass = currentPass();
        seen.push({ key, signal: pass?.signal });
        pass?.step(`walking ${key}`);
        const gate = gates.get(key);
        return gate ? gate() : `${key} done`;
    };
    const jobs = [
        { key: "stuck", everyMs: 60_000, leaseMs: null, timeoutMs: 5_000, run: body("stuck") },
        { key: "heavy-a", everyMs: 60_000, leaseMs: null, heavy: true, run: body("heavy-a") },
        { key: "heavy-b", everyMs: 60_000, leaseMs: null, heavy: true, run: body("heavy-b") },
        { key: "heavy-c", everyMs: 60_000, leaseMs: null, heavy: true, run: body("heavy-c") },
        { key: "heavy-d", everyMs: 60_000, leaseMs: null, heavy: true, run: body("heavy-d") }
    ];
    return {
        runJobBody: (job: { run: () => Promise<unknown> }) => job.run(),
        SCHEDULED_JOBS: jobs,
        scheduledJobs: () => jobs
    };
});

const { jitterSpreadMs, passTimeoutMs, runScheduledJob, slots } = await import(
    "../../src/lib/cron/scheduler"
);

function starts(key: string): number {
    return seen.filter((entry) => entry.key === key).length;
}

/** A body that never settles unless it honors its signal, and says when it ends. */
function wedged(honorsAbort: boolean): { ended: () => boolean; release: () => void } {
    let ended = false;
    let release = (): void => {};
    gates.set("stuck", () => {
        const signal = seen[seen.length - 1]?.signal;
        return new Promise((resolve, reject) => {
            release = () => {
                ended = true;
                resolve("late");
            };
            if (honorsAbort) {
                signal?.addEventListener("abort", () => {
                    ended = true;
                    reject(signal.reason);
                });
            }
        });
    });
    return { ended: () => ended, release: () => release() };
}

describe("a pass that overruns", () => {
    let errors: ReturnType<typeof vi.spyOn>;

    beforeAll(() => {
        vi.useFakeTimers();
        errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    });

    afterAll(() => {
        vi.useRealTimers();
        errors.mockRestore();
    });

    afterEach(() => {
        gates.delete("stuck");
    });

    it("is aborted at its time, and its work sees the abort", async () => {
        const body = wedged(true);
        const pass = runScheduledJob("stuck");
        const settled = expect(pass).rejects.toThrow("ran past 5s");
        await vi.advanceTimersByTimeAsync(5_000);
        await settled;
        expect(seen[seen.length - 1]?.signal?.aborted).toBe(true);
        expect(body.ended()).toBe(true);
    });

    it("logs the job, how long it ran and the step it was stuck in", () => {
        const line = errors.mock.calls.map((call) => String(call[0])).find((text) => text.includes("was aborted"));
        expect(line).toBe("polaris: the stuck pass was aborted after 5s, while walking stuck");
    });

    it("never starts a second copy while an aborted one is still running", async () => {
        const body = wedged(false);
        const pass = runScheduledJob("stuck");
        const settled = expect(pass).rejects.toThrow("ran past");
        await vi.advanceTimersByTimeAsync(5_000);
        await settled;
        const before = starts("stuck");

        // The abort did not reach it: it is still in there, so nothing joins it.
        await expect(runScheduledJob("stuck")).resolves.toBeNull();
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        await expect(runScheduledJob("stuck")).resolves.toBeNull();
        expect(starts("stuck")).toBe(before);

        // Once it does end, the job is free again.
        body.release();
        await vi.advanceTimersByTimeAsync(0);
        gates.delete("stuck");
        await expect(runScheduledJob("stuck")).resolves.toBe("stuck done");
        expect(starts("stuck")).toBe(before + 1);
    });

    it("is started again beside one that never ends, but only after the hold", async () => {
        wedged(false);
        const pass = runScheduledJob("stuck");
        const settled = expect(pass).rejects.toThrow("ran past");
        await vi.advanceTimersByTimeAsync(5_000);
        await settled;
        gates.delete("stuck");
        await vi.advanceTimersByTimeAsync(29 * 60_000);
        await expect(runScheduledJob("stuck")).resolves.toBeNull();
        await vi.advanceTimersByTimeAsync(60_000);
        await expect(runScheduledJob("stuck")).resolves.toBe("stuck done");
    });
});

describe("how long a pass may run", () => {
    it("takes the job's own time, then its lease, then ten minutes, and never more than thirty", () => {
        expect(passTimeoutMs({ timeoutMs: 90_000, leaseMs: 5 * 60_000 })).toBe(90_000);
        expect(passTimeoutMs({ leaseMs: 5 * 60_000 })).toBe(5 * 60_000);
        expect(passTimeoutMs({ leaseMs: null })).toBe(10 * 60_000);
        expect(passTimeoutMs({ leaseMs: 2 * 60 * 60_000 })).toBe(30 * 60_000);
    });
});

describe("the spread on a start", () => {
    it("stays inside a quarter of the cadence, half the tick and twenty seconds", () => {
        expect(jitterSpreadMs(60_000, 60_000)).toBe(15_000);
        expect(jitterSpreadMs(10 * 60_000, 60_000)).toBe(20_000);
        expect(jitterSpreadMs(15_000, 15_000)).toBe(3_750);
        expect(jitterSpreadMs(1_000, 1_000)).toBe(250);
        for (const [every, tick] of [
            [60_000, 60_000],
            [5_000, 5_000],
            [24 * 60 * 60_000, 60_000]
        ]) {
            const spread = jitterSpreadMs(every, tick);
            expect(spread).toBeGreaterThanOrEqual(0);
            expect(spread).toBeLessThanOrEqual(Math.min(20_000, tick / 2, every / 4));
        }
    });
});

describe("the ceiling on heavy passes", () => {
    it("lets only that many in at once and hands each freed place on in order", async () => {
        const limit = slots(2);
        const first = await limit.acquire();
        const second = await limit.acquire();
        let third = false;
        const waiting = limit.acquire().then((release) => {
            third = true;
            return release;
        });
        await Promise.resolve();
        expect(third).toBe(false);
        expect(limit.busy()).toBe(2);
        first();
        // Released twice is still one place given back.
        first();
        const release = await waiting;
        expect(third).toBe(true);
        expect(limit.busy()).toBe(2);
        second();
        release();
        expect(limit.busy()).toBe(0);
    });

    it("keeps the scheduler's heavy passes to three at a time", async () => {
        const releases = new Map<string, () => void>();
        for (const key of ["heavy-a", "heavy-b", "heavy-c", "heavy-d"]) {
            gates.set(key, () => new Promise<string>((resolve) => releases.set(key, () => resolve(key))));
        }
        const passes = ["heavy-a", "heavy-b", "heavy-c", "heavy-d"].map((key) => runScheduledJob(key));
        await vi.waitFor(() => expect(releases.size).toBe(3));
        expect(starts("heavy-d")).toBe(0);
        releases.get("heavy-a")?.();
        await vi.waitFor(() => expect(starts("heavy-d")).toBe(1));
        for (const key of ["heavy-b", "heavy-c", "heavy-d"]) releases.get(key)?.();
        await expect(Promise.all(passes)).resolves.toEqual(["heavy-a", "heavy-b", "heavy-c", "heavy-d"]);
    });
});
