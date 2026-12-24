/**
 * The background sweep of the sealed groups (decision 1): at most once a day per
 * account and browser, nothing without a place to remember it.
 */

import { describe, expect, it, vi } from "vitest";
import {
    configureSealedChat,
    mergeSweepAsks,
    scheduleSweep,
    sweepAnnouncedRemoval,
    SWEEP_EVERY_MS
} from "@/lib/chat/e2ee/sealed-chat";

const USER = "0190f0a0-0000-7000-8000-0000000000a1";

function notes() {
    const held = new Map<string, string>();
    return {
        getItem: (key: string) => held.get(key) ?? null,
        setItem: (key: string, value: string) => void held.set(key, value),
        held
    };
}

const swept = async () => ({ rotated: [], failed: [] });
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("when the background sweep runs", () => {
    it("runs the first time, and not again within a day", async () => {
        const memory = notes();
        expect(scheduleSweep(USER, 1_000_000, memory, swept)).toBe(true);
        await settled();
        expect(scheduleSweep(USER, 1_000_000 + SWEEP_EVERY_MS - 1, memory, swept)).toBe(false);
        expect(scheduleSweep(USER, 1_000_000 + SWEEP_EVERY_MS, memory, swept)).toBe(true);
        await settled();
    });

    it("counts each account on its own", async () => {
        const memory = notes();
        expect(scheduleSweep(USER, 5_000_000, memory, swept)).toBe(true);
        expect(
            scheduleSweep("0190f0a0-0000-7000-8000-0000000000b2", 5_000_000, memory, swept)
        ).toBe(true);
        await settled();
    });

    it("does not use up the day on a pass that failed, left a conversation behind or never ran", async () => {
        const memory = notes();
        expect(scheduleSweep(USER, 1, memory, () => null)).toBe(false);
        expect(scheduleSweep(USER, 1, memory, () => Promise.reject(new Error("x")))).toBe(true);
        await settled();
        const partly = async () => ({ rotated: [], failed: ["a"] });
        expect(scheduleSweep(USER, 2, memory, partly)).toBe(true);
        await settled();
        expect(memory.held.size).toBe(0);
        expect(scheduleSweep(USER, 3, memory, swept)).toBe(true);
        await settled();
        expect(memory.held.size).toBe(1);
    });

    it("starts one pass at a time", async () => {
        const memory = notes();
        expect(scheduleSweep(USER, 1, memory, swept)).toBe(true);
        expect(scheduleSweep(USER, 1, memory, swept)).toBe(false);
        await settled();
    });

    it("does nothing where nothing can be remembered", () => {
        expect(scheduleSweep(USER, 1, null, swept)).toBe(false);
    });
});

describe("sweeps asked for while one runs", () => {
    it("fold into one that covers everything each asked for", () => {
        expect(mergeSweepAsks({ limit: 200 }, {})).toEqual({ only: undefined, limit: undefined });
        expect(mergeSweepAsks({ only: ["a"], limit: 5 }, { only: ["b", "a"], limit: 9 })).toEqual({
            only: ["a", "b"],
            limit: 9
        });
        expect(mergeSweepAsks({ only: ["a"] }, { limit: 200 })).toEqual({
            only: undefined,
            limit: undefined
        });
    });
});

describe("an announced removal heard by several tabs", () => {
    it("takes its turn, and does nothing once a sweep started after it was heard", async () => {
        const memory = notes();
        const asked: string[] = [];
        vi.stubGlobal("localStorage", memory);
        vi.stubGlobal("navigator", {
            locks: {
                request: async (name: string, work: () => Promise<void>) => {
                    asked.push(name);
                    await work();
                }
            }
        });
        try {
            // With sealed chat off nothing sweeps, so nothing is stamped as swept.
            await sweepAnnouncedRemoval(swept);
            expect(memory.held.size).toBe(0);
            asked.length = 0;
            configureSealedChat(USER);
            await sweepAnnouncedRemoval(swept);
            expect(asked).toHaveLength(1);
            expect(memory.held.size).toBe(1);
            const [key] = [...memory.held.keys()];
            const later = String(Date.now() + 60_000);
            memory.setItem(key!, later);
            await sweepAnnouncedRemoval(swept);
            expect(memory.held.get(key!)).toBe(later);
        } finally {
            configureSealedChat(null);
            vi.unstubAllGlobals();
        }
    });
});
