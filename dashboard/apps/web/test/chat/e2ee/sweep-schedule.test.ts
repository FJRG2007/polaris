/**
 * The background sweep of the sealed groups (decision 1): at most once a day per
 * account and browser, nothing without a place to remember it.
 */

import { describe, expect, it } from "vitest";
import { mergeSweepAsks, scheduleSweep, SWEEP_EVERY_MS } from "@/lib/chat/e2ee/sealed-chat";

const USER = "0190f0a0-0000-7000-8000-0000000000a1";

function notes() {
    const held = new Map<string, string>();
    return {
        getItem: (key: string) => held.get(key) ?? null,
        setItem: (key: string, value: string) => void held.set(key, value),
        held
    };
}

describe("when the background sweep runs", () => {
    it("runs the first time, and not again within a day", () => {
        const memory = notes();
        expect(scheduleSweep(USER, 1_000_000, memory)).toBe(true);
        expect(scheduleSweep(USER, 1_000_000 + SWEEP_EVERY_MS - 1, memory)).toBe(false);
        expect(scheduleSweep(USER, 1_000_000 + SWEEP_EVERY_MS, memory)).toBe(true);
    });

    it("counts each account on its own", () => {
        const memory = notes();
        expect(scheduleSweep(USER, 5_000_000, memory)).toBe(true);
        expect(scheduleSweep("0190f0a0-0000-7000-8000-0000000000b2", 5_000_000, memory)).toBe(true);
    });

    it("does nothing where nothing can be remembered", () => {
        expect(scheduleSweep(USER, 1, null)).toBe(false);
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
