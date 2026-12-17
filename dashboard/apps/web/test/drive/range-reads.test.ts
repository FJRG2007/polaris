import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    countPlayback,
    forgetRangeReads,
    playbackCounted,
    recentStat
} from "@/lib/drive/range-reads";

beforeEach(() => forgetRangeReads());
afterEach(() => vi.useRealTimers());

describe("recentStat", () => {
    it("always asks for a request without a range", async () => {
        const read = vi.fn(async () => 1);
        await recentStat("k", false, read);
        await recentStat("k", false, read);
        expect(read).toHaveBeenCalledTimes(2);
    });

    it("reuses the answer for a seek, for a few seconds only", async () => {
        vi.useFakeTimers();
        const read = vi.fn(async () => 1);
        await recentStat("k", false, read);
        await recentStat("k", true, read);
        expect(read).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(6000);
        await recentStat("k", true, read);
        expect(read).toHaveBeenCalledTimes(2);
    });

    it("keeps files apart", async () => {
        const read = vi.fn(async () => 1);
        await recentStat("a", false, read);
        await recentStat("b", true, read);
        expect(read).toHaveBeenCalledTimes(2);
    });
});

describe("a visitor's playback", () => {
    it("is counted for a while and then no longer", () => {
        vi.useFakeTimers();
        expect(playbackCounted("v")).toBe(false);
        countPlayback("v");
        expect(playbackCounted("v")).toBe(true);
        vi.advanceTimersByTime(11 * 60 * 1000);
        expect(playbackCounted("v")).toBe(false);
    });
});
