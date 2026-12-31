/**
 * The launcher window is the size of its panel, centered across the work area of
 * the display it opens on, a fixed way down it: on an ultrawide display with two
 * others above it, at any scale factor, on a small screen and at any page zoom.
 */

import { describe, expect, it } from "vitest";
import { fitWithin, LAUNCHER_PANEL_CSS, launcherBounds, samePlace, viewportOff, type PlacementDisplay } from "../../src/main/launcher-placement";

/** A 5120x1440 primary display with a 48 px taskbar. */
const primary: PlacementDisplay = { bounds: { x: 0, y: 0, width: 5120, height: 1440 }, workArea: { x: 0, y: 0, width: 5120, height: 1392 } };
/** Two 1920x1080 displays above it. */
const upperLeft: PlacementDisplay = { bounds: { x: 1957, y: -1080, width: 1920, height: 1080 }, workArea: { x: 1957, y: -1080, width: 1920, height: 1032 } };
const upperRight: PlacementDisplay = { bounds: { x: 3877, y: -1080, width: 1920, height: 1080 }, workArea: { x: 3877, y: -1080, width: 1920, height: 1080 } };
const high = { x: 200, y: -1440, width: 2560, height: 1400 };
const side = { x: -1280, y: 100, width: 1280, height: 984 };
const hd = { x: 0, y: 0, width: 1920, height: 1040 };

describe("launcherBounds", () => {
    it("centers a panel-sized window on the ultrawide display, not one covering it", () => {
        expect(launcherBounds(primary, 1)).toEqual({ x: 2160, y: 336, width: 800, height: 720 });
    });

    it("does the same on each display above it, with negative y", () => {
        expect(launcherBounds(upperLeft, 1)).toEqual({ x: 2517, y: -924, width: 800, height: 720 });
        expect(launcherBounds(upperRight, 1)).toEqual({ x: 4437, y: -900, width: 800, height: 720 });
    });

    it("stays centered in DIPs whatever each display's scale factor", () => {
        // The ultrawide at 125% is 4096x1152 DIPs, a 1080p panel at 150% is 1280x720.
        const scaled: PlacementDisplay = { bounds: { x: 0, y: 0, width: 4096, height: 1152 }, workArea: { x: 0, y: 0, width: 4096, height: 1113.6 } };
        const small: PlacementDisplay = { bounds: { x: 1570, y: -720, width: 1280, height: 720 }, workArea: { x: 1570, y: -720, width: 1280, height: 688 } };
        expect(launcherBounds(scaled, 1)).toEqual({ x: 1648, y: 197, width: 800, height: 720 });
        // No room for the whole height: the work area's, from its top.
        expect(launcherBounds(small, 1)).toEqual({ x: 1810, y: -720, width: 800, height: 688 });
    });

    it("stays in the middle of a work area that ends above the taskbar", () => {
        const laptop: PlacementDisplay = { bounds: { x: 0, y: 0, width: 1366, height: 900 }, workArea: { x: 0, y: 0, width: 1366, height: 860 } };
        expect(launcherBounds(laptop, 1)).toEqual({ x: 283, y: 70, width: 800, height: 720 });
    });

    it("grows with the page's zoom, so the page keeps the same CSS size, and treats a bad zoom as none", () => {
        expect(launcherBounds(primary, 1.5)).toEqual({ x: 1960, y: 156, width: 1200, height: 1080 });
        expect(launcherBounds(primary, Number.NaN)).toEqual(launcherBounds(primary, 1));
    });

    it("uses the display's bounds when a window manager reports an empty work area", () => {
        expect(launcherBounds({ ...primary, workArea: { x: 0, y: 0, width: 0, height: 0 } }, 1)).toEqual({ x: 2160, y: 360, width: 800, height: 720 });
    });
});

describe("LAUNCHER_PANEL_CSS", () => {
    it("centers the panel in the window, at a distance from the left that a wider window does not change", () => {
        expect(LAUNCHER_PANEL_CSS).toContain("left: min(50vw, 400px) !important");
        expect(LAUNCHER_PANEL_CSS).toContain("--tw-translate-y: -50% !important");
        expect(LAUNCHER_PANEL_CSS).toContain("top: 50% !important");
    });
});

describe("fitWithin", () => {
    const area = hd;

    it("shrinks a window bigger than the work area to it", () => {
        expect(fitWithin({ x: -200, y: -300, width: 4000, height: 3000 }, area)).toEqual(area);
    });

    it("moves a window hanging off an edge back inside, keeping its size", () => {
        expect(fitWithin({ x: 1700, y: -50, width: 640, height: 400 }, area)).toEqual({ x: 1280, y: 0, width: 640, height: 400 });
        expect(fitWithin({ x: 100, y: -1200, width: 640, height: 400 }, high)).toEqual({ x: 200, y: -1200, width: 640, height: 400 });
        expect(fitWithin({ x: -1400, y: 900, width: 640, height: 400 }, side)).toEqual({ x: -1280, y: 684, width: 640, height: 400 });
    });
});

describe("samePlace", () => {
    it("tolerates the pixel a scale factor rounds away, not a window on the wrong display", () => {
        expect(samePlace({ x: 1, y: 0, width: 1919, height: 1040 }, hd)).toBe(true);
        expect(samePlace({ x: 200, y: -1440, width: 3840, height: 2100 }, high)).toBe(false);
    });
});

describe("viewportOff", () => {
    it("catches a window drawn by another display's scale while getBounds reports the asked bounds", () => {
        expect(viewportOff({ width: 1920, height: 1040 }, hd, 1)).toBe(false);
        expect(viewportOff({ width: 1921, height: 1039 }, hd, 1)).toBe(false);
        expect(viewportOff({ width: 2880, height: 1560 }, hd, 1)).toBe(true);
    });

    it("undoes the page's zoom before comparing, and treats a bad zoom as none", () => {
        expect(viewportOff({ width: 1536, height: 832 }, hd, 1.25)).toBe(false);
        expect(viewportOff({ width: 1920, height: 1040 }, hd, Number.NaN)).toBe(false);
    });
});


describe("the launcher panel's design", () => {
    it("is one fixed box with one-line rows, only around a search", () => {
        expect(LAUNCHER_PANEL_CSS).toContain('[role="dialog"]:has([data-search-list])');
        expect(LAUNCHER_PANEL_CSS).toContain("height: 460px !important");
        expect(LAUNCHER_PANEL_CSS).toContain("[data-search-option] { min-height: 36px");
    });

    it("styles marks the shared panel really draws", async () => {
        const { readFile } = await import("node:fs/promises");
        const panel = await readFile(new URL("../../../../dashboard/packages/ui/src/search/search-panel.tsx", import.meta.url), "utf8");
        for (const mark of new Set(LAUNCHER_PANEL_CSS.match(/data-search-[a-z]+/g))) expect(panel).toContain(`${mark}=""`);
    });
});
