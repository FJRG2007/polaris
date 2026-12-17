import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    continuePlayback,
    countPlayback,
    forgetRangeReads,
    forgetStatsOnWrite,
    playbackCounted,
    recentStat
} from "@/lib/drive/range-reads";

const plain = new Headers();
const seek = new Headers({ range: "bytes=5-" });

beforeEach(() => forgetRangeReads());
afterEach(() => vi.useRealTimers());

describe("recentStat", () => {
    it("always asks for a request without a range", async () => {
        const read = vi.fn(async () => 1);
        await recentStat("k", plain, read);
        await recentStat("k", plain, read);
        expect(read).toHaveBeenCalledTimes(2);
    });

    it("reuses the answer for a seek, for a few seconds only", async () => {
        vi.useFakeTimers();
        const read = vi.fn(async () => 1);
        await recentStat("k", plain, read);
        await recentStat("k", seek, read);
        expect(read).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(6000);
        await recentStat("k", seek, read);
        expect(read).toHaveBeenCalledTimes(2);
    });

    it("asks again when the request says which version it holds", async () => {
        const read = vi.fn(async () => 1);
        await recentStat("k", seek, read);
        await recentStat("k", new Headers({ range: "bytes=5-", "if-range": '"v1"' }), read);
        expect(read).toHaveBeenCalledTimes(2);
    });

    it.each(["writeStream", "move", "delete"] as const)("asks again after a %s", async (change) => {
        const driver = forgetStatsOnWrite({
            writeStream: vi.fn(),
            move: vi.fn(),
            delete: vi.fn()
        });
        const read = vi.fn(async () => 1);
        await recentStat("k", seek, read);
        await (driver[change] as (path: string) => Promise<unknown>)("a.mp4");
        await recentStat("k", seek, read);
        expect(read).toHaveBeenCalledTimes(2);
    });

    it("does not keep an answer that a write overtook", async () => {
        const driver = forgetStatsOnWrite({
            writeStream: vi.fn(),
            move: vi.fn(),
            delete: vi.fn()
        });
        await recentStat("k", seek, async () => {
            await driver.delete("a.mp4");
            return 1;
        });
        const read = vi.fn(async () => 2);
        expect(await recentStat("k", seek, read)).toBe(2);
    });

    it("keeps files apart", async () => {
        const read = vi.fn(async () => 1);
        await recentStat("a", plain, read);
        await recentStat("b", seek, read);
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
        continuePlayback("v");
        expect(playbackCounted("v")).toBe(false);
    });

    it("stays counted while it plays, up to a ceiling", () => {
        vi.useFakeTimers();
        countPlayback("v");
        const played = (minutes: number) => {
            for (let passed = 0; passed < minutes; passed += 5) {
                vi.advanceTimersByTime(5 * 60 * 1000);
                continuePlayback("v");
            }
        };
        played(5 * 60);
        expect(playbackCounted("v")).toBe(true);
        played(60);
        expect(playbackCounted("v")).toBe(false);
    });
});
