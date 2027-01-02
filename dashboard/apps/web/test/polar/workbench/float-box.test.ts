import { describe, expect, it } from "vitest";
import { clampBox, keptBox } from "@/lib/polar/workbench/float-box";

const view = { width: 1200, height: 800 };

describe("where the floating terminal sits", () => {
    it("is never off the window or smaller than it reads", () => {
        expect(clampBox({ x: -50, y: 900, width: 100, height: 100 }, view)).toEqual({
            x: 0,
            y: 520,
            width: 420,
            height: 280
        });
    });

    it("gives way to a window smaller than it", () => {
        const small = { width: 300, height: 200 };
        expect(keptBox(null, small)).toEqual({ x: 0, y: 0, width: 300, height: 200 });
    });

    it("takes the kept place, and the corner when what was kept is not one", () => {
        expect(keptBox("10,20,500,300", view)).toEqual({ x: 10, y: 20, width: 500, height: 300 });
        expect(keptBox("10,x", view)).toEqual({ x: 528, y: 380, width: 640, height: 360 });
    });
});
