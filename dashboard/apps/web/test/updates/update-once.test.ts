/**
 * One update at a time.
 *
 * The host command removes the updater container before starting one, so a
 * second press killed the run in progress. Pinned: while a run is going - in the
 * copy before it, or writing its log - every further start attaches to it, on
 * any container, and a run that never started or died lets go.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rows = new Map<string, string>();
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => rows.get(key) ?? null,
    swapSetting: async (key: string, expected: string | null, value: string) => {
        if ((rows.get(key) ?? null) !== expected) return false;
        rows.set(key, value);
        return true;
    }
}));

const { runUpdateOnce, currentUpdateRun } = await import("../../src/lib/update-timing-store");

const MINUTE = 60_000;
const start = vi.fn(async () => "started" as string);

beforeEach(() => {
    rows.clear();
    start.mockClear();
    start.mockResolvedValue("started");
    vi.useFakeTimers({ now: Date.parse("2026-01-01T12:00:00Z") });
});
afterEach(() => vi.useRealTimers());

describe("a second start while one is going", () => {
    it("runs one updater for two presses at the same moment", async () => {
        const both = await Promise.all([runUpdateOnce(null, start), runUpdateOnce(null, start)]);
        expect(both).toEqual(["started", "started"]);
        expect(start).toHaveBeenCalledTimes(1);
    });

    it("attaches during the copy, with the previous run's log still on disk", async () => {
        const old = { exitCode: 0, endedAt: Date.now() - 60 * MINUTE };
        await runUpdateOnce(old, start);
        vi.advanceTimersByTime(MINUTE);
        await runUpdateOnce(old, start);
        expect(start).toHaveBeenCalledTimes(1);
        expect(await currentUpdateRun(old)).not.toBeNull();
    });

    it("attaches to an updater that is writing, long after the start", async () => {
        await runUpdateOnce(null, start);
        vi.advanceTimersByTime(20 * MINUTE);
        await runUpdateOnce({ exitCode: null, endedAt: Date.now() - MINUTE }, start);
        expect(start).toHaveBeenCalledTimes(1);
    });

    it("attaches to a writing updater nobody here accepted", async () => {
        await runUpdateOnce({ exitCode: null, endedAt: Date.now() }, start);
        expect(start).not.toHaveBeenCalled();
    });
});

describe("letting go", () => {
    it("releases a start the host refused, or that threw", async () => {
        start.mockResolvedValueOnce("unreachable");
        expect(await runUpdateOnce(null, start)).toBe("unreachable");
        start.mockRejectedValueOnce(new Error("copy failed"));
        await expect(runUpdateOnce(null, start)).rejects.toThrow("copy failed");
        expect(await runUpdateOnce(null, start)).toBe("started");
        expect(start).toHaveBeenCalledTimes(3);
    });

    it.each([
        ["never wrote a line", () => null],
        ["failed", () => ({ exitCode: 1, endedAt: Date.now() - MINUTE })],
        ["went quiet without a result", () => ({ exitCode: null, endedAt: Date.now() - 11 * MINUTE })]
    ])("allows another once a run %s", async (_name, outcome) => {
        await runUpdateOnce(null, start);
        vi.advanceTimersByTime(30 * MINUTE);
        await runUpdateOnce(outcome(), start);
        expect(start).toHaveBeenCalledTimes(2);
    });
});
