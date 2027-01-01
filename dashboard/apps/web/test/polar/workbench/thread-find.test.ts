import { describe, expect, it } from "vitest";
import * as find from "@/lib/polar/thread-find";

describe("find in a conversation", () => {
    it("ignores case and accents and keeps the places", () => {
        expect(find.findOffsets("Acción y ACCION", "accion")).toEqual([0, 9]);
        expect(find.findOffsets("aaaa", "aa")).toEqual([0, 2]);
        expect(find.findOffsets("anything", "")).toEqual([]);
    });

    it("names the blocks that match", () => {
        expect(find.findBlocks(["Run the tests", "done", "tests passed"], " tests ")).toEqual([0, 2]);
        expect(find.findBlocks(["a"], "   ")).toEqual([]);
    });

    it("keeps the shown match, else takes the newest, and walks round", () => {
        expect(find.keptMatch([1, 4], 1)).toBe(1);
        expect(find.keptMatch([1, 4], 2)).toBe(4);
        expect(find.keptMatch([], 2)).toBeNull();
        expect(find.nextMatch([1, 4], 4, 1)).toBe(1);
        expect(find.nextMatch([1, 4], 1, -1)).toBe(4);
        expect(find.nextMatch([], 1, 1)).toBeNull();
    });
});
