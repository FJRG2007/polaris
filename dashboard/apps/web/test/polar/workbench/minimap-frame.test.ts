import { describe, expect, it } from "vitest";
import { dragPace, inkOf, mapFrame } from "@/lib/polar/workbench/minimap-frame";

describe("the small map of a file", () => {
    it("holds a whole file that fits", () => {
        expect(mapFrame(100, { from: 40, to: 70 }, 400)).toEqual({ first: 1, count: 100 });
    });

    it("moves through a longer one with the scroll, end to end", () => {
        // 200 rows of 1000 lines, 50 of them on screen.
        expect(mapFrame(1000, { from: 1, to: 50 }, 400)).toEqual({ first: 1, count: 200 });
        expect(mapFrame(1000, { from: 951, to: 1000 }, 400)).toEqual({ first: 801, count: 200 });
        const middle = mapFrame(1000, { from: 476, to: 525 }, 400);
        expect(middle).toEqual({ first: 401, count: 200 });
    });

    it("reaches the end of the file when dragged to the end of the map", () => {
        const seen = { from: 1, to: 50 };
        // From the top, the marked part has 150 rows left to travel.
        expect(150 * dragPace(1000, seen, 400)).toBe(950);
        expect(dragPace(100, seen, 400)).toBe(1);
    });

    it("inks the words and not the space between them", () => {
        expect(inkOf("\tif (a)", 0, 7, 76)).toEqual([
            { from: 4, to: 6 },
            { from: 7, to: 10 }
        ]);
        expect(inkOf("ab cd", 3, 5, 76)).toEqual([{ from: 3, to: 5 }]);
        expect(inkOf("x".repeat(500), 0, 500, 76)).toEqual([{ from: 0, to: 76 }]);
        expect(inkOf("", 0, 0, 76)).toEqual([]);
    });
});
