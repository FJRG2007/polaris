/**
 * What `/api/version` tells the tabs about an update under way. Pinned: the same
 * route says whether Polaris answers at all, so a database that does not answer
 * makes it say "no update" quickly instead of making the probe time out.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let read: () => Promise<string | null> = async () => null;
const getSetting = vi.fn(() => read());
vi.mock("@/lib/setting-store", () => ({ getSetting, swapSetting: async () => true }));

const { resetUpdateUnderway, updateUnderwayNow } = await import("@/lib/update-timing-store");

beforeEach(() => {
    resetUpdateUnderway();
    getSetting.mockClear();
    vi.stubEnv("POLARIS_BUILD_SHA", "old");
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

describe("updateUnderwayNow", () => {
    it("says an update is under way while the build that accepted it serves", async () => {
        const now = Date.now();
        read = async () => JSON.stringify({ run: { startedAt: now - 60_000, from: "old" }, history: [] });
        expect(await updateUnderwayNow(now)).toBe(true);
    });

    it("answers no, quickly, when the database does not answer", async () => {
        read = () => new Promise(() => undefined);
        const answer = updateUnderwayNow();
        await vi.advanceTimersByTimeAsync(400);
        expect(await answer).toBe(false);
    });

    it("answers no when the read fails", async () => {
        read = async () => {
            throw new Error("connection refused");
        };
        expect(await updateUnderwayNow()).toBe(false);
    });

    it("reads the database at most every few seconds", async () => {
        read = async () => null;
        const now = Date.now();
        await updateUnderwayNow(now);
        await updateUnderwayNow(now + 1_000);
        expect(getSetting).toHaveBeenCalledTimes(1);
        await updateUnderwayNow(now + 6_000);
        expect(getSetting).toHaveBeenCalledTimes(2);
    });
});
