/**
 * The launcher opens on the display the pointer is on, covering that display's
 * work area and nothing else, whatever the arrangement: a display above or left
 * of the primary one (negative coordinates), mixed scale factors, a display
 * just unplugged.
 */

import { describe, expect, it } from "vitest";
import { fitWithin, launcherBounds, launcherDisplay, nextAsk, samePlace, viewportOff, type PlacementDisplay } from "../../src/main/launcher-placement";

/** A 1920x1080 primary display at 1x with a 40 px taskbar at the bottom. */
const primary: PlacementDisplay = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
/** A display placed above the primary one: negative y. */
const above: PlacementDisplay = { id: 2, bounds: { x: 200, y: -1440, width: 2560, height: 1440 }, workArea: { x: 200, y: -1440, width: 2560, height: 1400 } };
/** A display placed left of the primary one: negative x. */
const left: PlacementDisplay = { id: 3, bounds: { x: -1280, y: 100, width: 1280, height: 1024 }, workArea: { x: -1280, y: 100, width: 1280, height: 984 } };

describe("launcherDisplay", () => {
    it("picks the display above the primary one when the pointer is on it", () => {
        expect(launcherDisplay({ displays: [primary, above], cursor: { x: 900, y: -20 }, focused: null, primaryId: 1 })?.id).toBe(2);
        expect(launcherBounds({ displays: [primary, above], cursor: { x: 900, y: -20 }, focused: null, primaryId: 1 })).toEqual(above.workArea);
    });

    it("picks the primary display when the pointer is on it, though another sits above", () => {
        expect(launcherBounds({ displays: [above, primary], cursor: { x: 1900, y: 5 }, focused: null, primaryId: 1 })).toEqual(primary.workArea);
    });

    it("picks the display left of the primary one, with negative x", () => {
        expect(launcherBounds({ displays: [primary, left], cursor: { x: -1, y: 500 }, focused: null, primaryId: 1 })).toEqual(left.workArea);
    });

    it("answers in DIPs whatever each display's scale factor", () => {
        // A 4K panel at 200% is 1920x1080 DIPs; a 1440p one at 125% beside it is 2048x1152.
        const hiDpi: PlacementDisplay = { id: 4, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1032 } };
        const midDpi: PlacementDisplay = { id: 5, bounds: { x: 1920, y: -72, width: 2048, height: 1152 }, workArea: { x: 1920, y: -72, width: 2048, height: 1104 } };
        const input = { displays: [hiDpi, midDpi], focused: null, primaryId: 4 };
        expect(launcherBounds({ ...input, cursor: { x: 1919, y: 500 } })).toEqual(hiDpi.workArea);
        expect(launcherBounds({ ...input, cursor: { x: 1920, y: -72 } })).toEqual(midDpi.workArea);
    });

    it("rounds a fractional work area into whole pixels inside the display", () => {
        const scaled: PlacementDisplay = { id: 6, bounds: { x: 1920, y: 0, width: 1706.67, height: 960 }, workArea: { x: 1920, y: 0, width: 1706.67, height: 928.5 } };
        const bounds = launcherBounds({ displays: [primary, scaled], cursor: { x: 2000, y: 10 }, focused: null, primaryId: 1 });
        expect(bounds).toEqual({ x: 1920, y: 0, width: 1706, height: 928 });
    });

    it("falls back to the focused window's display, then the primary one, when the pointer is on none (its display was unplugged)", () => {
        const gone = { x: 900, y: -20 };
        expect(launcherDisplay({ displays: [primary, left], cursor: gone, focused: { x: -1000, y: 200, width: 600, height: 400 }, primaryId: 1 })?.id).toBe(3);
        expect(launcherDisplay({ displays: [left, primary], cursor: gone, focused: null, primaryId: 1 })?.id).toBe(1);
        // The focused window was on the unplugged display too.
        expect(launcherDisplay({ displays: [left, primary], cursor: gone, focused: { x: 800, y: -600, width: 600, height: 400 }, primaryId: 1 })?.id).toBe(1);
    });

    it("uses any display left when the primary id names none, and none with no display at all", () => {
        expect(launcherDisplay({ displays: [left], cursor: { x: 5000, y: 5000 }, focused: null, primaryId: 9 })?.id).toBe(3);
        expect(launcherBounds({ displays: [], cursor: { x: 0, y: 0 }, focused: null, primaryId: null })).toBeNull();
    });

    it("covers the display's bounds when a window manager reports an empty work area", () => {
        const empty: PlacementDisplay = { ...primary, workArea: { x: 0, y: 0, width: 0, height: 0 } };
        expect(launcherBounds({ displays: [empty], cursor: { x: 10, y: 10 }, focused: null, primaryId: 1 })).toEqual(primary.bounds);
    });

    it("never spills past the display when the work area reported is larger than it", () => {
        const odd: PlacementDisplay = { ...above, workArea: { x: 0, y: -1500, width: 4000, height: 2000 } };
        expect(launcherBounds({ displays: [odd], cursor: { x: 300, y: -100 }, focused: null, primaryId: 2 })).toEqual(above.bounds);
    });
});

describe("fitWithin", () => {
    const area = primary.workArea;

    it("shrinks a window bigger than the work area to it", () => {
        expect(fitWithin({ x: -200, y: -300, width: 4000, height: 3000 }, area)).toEqual(area);
    });

    it("moves a window hanging off an edge back inside, keeping its size", () => {
        expect(fitWithin({ x: 1700, y: -50, width: 640, height: 400 }, area)).toEqual({ x: 1280, y: 0, width: 640, height: 400 });
        expect(fitWithin({ x: 100, y: -1200, width: 640, height: 400 }, above.workArea)).toEqual({ x: 200, y: -1200, width: 640, height: 400 });
        expect(fitWithin({ x: -1400, y: 900, width: 640, height: 400 }, left.workArea)).toEqual({ x: -1280, y: 684, width: 640, height: 400 });
    });
});

describe("samePlace", () => {
    it("tolerates the pixel a scale factor rounds away, not a window on the wrong display", () => {
        expect(samePlace({ x: 1, y: 0, width: 1919, height: 1040 }, primary.workArea)).toBe(true);
        expect(samePlace({ x: 200, y: -1440, width: 3840, height: 2100 }, above.workArea)).toBe(false);
    });
});

describe("viewportOff", () => {
    it("catches a window drawn by another display's scale while getBounds reports the asked bounds", () => {
        expect(viewportOff({ width: 1920, height: 1040 }, primary.workArea, 1)).toBe(false);
        expect(viewportOff({ width: 1921, height: 1039 }, primary.workArea, 1)).toBe(false);
        expect(viewportOff({ width: 2880, height: 1560 }, primary.workArea, 1)).toBe(true);
    });

    it("undoes the page's zoom before comparing, and treats a bad zoom as none", () => {
        expect(viewportOff({ width: 1536, height: 832 }, primary.workArea, 1.25)).toBe(false);
        expect(viewportOff({ width: 1920, height: 1040 }, primary.workArea, Number.NaN)).toBe(false);
    });
});

describe("nextAsk", () => {
    const wanted = primary.workArea;

    it("asks for the wanted bounds on the first correction", () => {
        expect(nextAsk(wanted, wanted, { width: 2880, height: 1560 }, 1, 0)).toEqual(wanted);
    });

    it("asks for the size that comes out as the wanted one when the window keeps coming out 1.5 times as large", () => {
        expect(nextAsk(wanted, wanted, { width: 2880, height: 1560 }, 1, 1)).toEqual({ x: 0, y: 0, width: 1280, height: 693 });
    });

    it("is relative to the last ask, so a second correction converges instead of oscillating", () => {
        const asked = { x: 0, y: 0, width: 1280, height: 693 };
        // Asked 1280 wide, the page now reports 1920: right. Reported 1600 would be a step further.
        expect(nextAsk(asked, wanted, { width: 1920, height: 1040 }, 1, 2)).toEqual({ x: 0, y: 0, width: 1280, height: 693 });
        expect(nextAsk(asked, wanted, { width: 1600, height: 900 }, 1, 2)).toEqual({ x: 0, y: 0, width: 1536, height: 801 });
    });

    it("undoes the page's zoom, keeps the wanted corner on another display, and bounds nonsense", () => {
        const second = { x: 1920, y: -72, width: 2048, height: 1104 };
        expect(nextAsk(second, second, { width: 1638.4, height: 883.2 }, 1.25, 1)).toEqual(second);
        expect(nextAsk(second, second, { width: 1, height: 1 }, 1, 1)).toMatchObject({ x: 1920, y: -72, width: 8192, height: 4416 });
        expect(nextAsk(second, second, { width: Number.NaN, height: 0 }, Number.NaN, 1)).toEqual(second);
    });
});
