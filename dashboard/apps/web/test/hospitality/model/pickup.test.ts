/**
 * The calling screen's rules: a number nothing was sent for is not shown as
 * preparing, a call stays half an hour, the newest call comes first, and an
 * order is called only once every live line is ready.
 */

import { describe, expect, it } from "vitest";
import { allFiredReady, CALLED_FOR_MS, callingBoard, pickupKey, pickupLabel } from "@polaris-app/hospitality/src/model/pickup";

const NOW = Date.parse("2026-11-29T13:00:00");

describe("callingBoard", () => {
    it("shows preparing numbers in order and skips one nothing was sent for", () => {
        const board = callingBoard([
            { id: "b", pickupNo: 12, readyAt: null, fired: 2 },
            { id: "a", pickupNo: 3, readyAt: null, fired: 1 },
            { id: "c", pickupNo: 14, readyAt: null, fired: 0 }
        ], NOW);
        expect(board.preparing.map((n) => n.no)).toEqual([3, 12]);
        expect(board.ready).toEqual([]);
    });

    it("lists the newest call first and drops a call older than half an hour", () => {
        const board = callingBoard([
            { id: "old", pickupNo: 1, readyAt: new Date(NOW - CALLED_FOR_MS - 1), fired: 1 },
            { id: "first", pickupNo: 4, readyAt: new Date(NOW - 60_000), fired: 1 },
            { id: "last", pickupNo: 2, readyAt: new Date(NOW - 1_000), fired: 1 }
        ], NOW);
        expect(board.ready.map((n) => n.no)).toEqual([2, 4]);
        expect(board.preparing).toEqual([]);
    });
});

describe("allFiredReady", () => {
    it("needs every live line ready, and at least one", () => {
        expect(allFiredReady(["ready", "ready", "void"])).toBe(true);
        expect(allFiredReady(["ready", "sent"])).toBe(false);
        expect(allFiredReady(["ready", "pending"])).toBe(false);
        expect(allFiredReady(["void"])).toBe(false);
        expect(allFiredReady([])).toBe(false);
    });

    it("counts a line already taken from the pass as done", () => {
        expect(allFiredReady(["served", "ready"])).toBe(true);
        expect(allFiredReady(["served", "sent"])).toBe(false);
    });
});

describe("pickup numbers", () => {
    it("start again every day and label as #n", () => {
        expect(pickupKey("v", new Date(2026, 10, 29, 23, 59))).toBe("v:pickup:2026-11-29");
        expect(pickupKey("v", new Date(2026, 10, 30, 0, 1))).toBe("v:pickup:2026-11-30");
        expect(pickupLabel(7)).toBe("#7");
    });
});
