import { describe, expect, it } from "vitest";
import { displayFor, parseTrackLine, shareTarget, windowOverlayBounds, type Rect } from "@/shared/share-target";

/** Two displays side by side: a 1080p one at 100 % and a 4K one at 150 %,
 *  in DIP as Electron reports them. */
const displays = [
    { id: 2528732444, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    { id: 2779098405, bounds: { x: 1920, y: 0, width: 2560, height: 1440 } }
];

/** Windows' own physical-to-DIP conversion for that layout: the secondary
 *  display starts at physical x 1920 and is scaled by 1.5. */
function toDip(rect: Rect): Rect {
    if (rect.x + rect.width / 2 < 1920) return rect;
    return { x: 1920 + (rect.x - 1920) / 1.5, y: rect.y / 1.5, width: rect.width / 1.5, height: rect.height / 1.5 };
}

describe("what a share source points at", () => {
    it("reads a screen and a window source id", () => {
        expect(shareTarget("screen:1:0", "2779098405")).toEqual({ kind: "screen", displayId: "2779098405" });
        expect(shareTarget("window:132456:0", "")).toEqual({ kind: "window", handle: 132456 });
    });

    it("refuses anything else", () => {
        expect(shareTarget("window:0:0", "")).toBeNull();
        expect(shareTarget("window:abc:0", "")).toBeNull();
        expect(shareTarget("tab:1:0", "")).toBeNull();
        expect(shareTarget("window:99999999999999999999:0", "")).toBeNull();
    });

    it("finds the shared display by id, or the only one", () => {
        expect(displayFor(displays, "2779098405")?.bounds.x).toBe(1920);
        expect(displayFor(displays, "")).toBeNull();
        expect(displayFor([displays[0]!], "")?.id).toBe(2528732444);
    });
});

describe("following a shared window", () => {
    it("reads the tracker's lines", () => {
        expect(parseTrackLine("s 100 50 900 650\r")).toEqual({ state: "shown", rect: { x: 100, y: 50, width: 800, height: 600 } });
        expect(parseTrackLine("s -1910 8 -10 1040")).toEqual({ state: "shown", rect: { x: -1910, y: 8, width: 1900, height: 1032 } });
        expect(parseTrackLine("h")).toEqual({ state: "hidden" });
        expect(parseTrackLine("g")).toEqual({ state: "gone" });
        expect(parseTrackLine("s 10 10 10 20")).toEqual({ state: "hidden" });
        expect(parseTrackLine("s 1 2 3")).toBeNull();
        expect(parseTrackLine("Add-Type : error")).toBeNull();
    });

    it("places the overlay over a window on a 100 % display as is", () => {
        expect(windowOverlayBounds({ x: 100, y: 50, width: 800, height: 600 }, toDip)).toEqual({ x: 100, y: 50, width: 800, height: 600 });
    });

    it("scales a window on a 150 % display into DIP, rounded inward", () => {
        // Physical 2400,301 - 3601,1201 on the 4K display.
        const bounds = windowOverlayBounds({ x: 2400, y: 301, width: 1201, height: 900 }, toDip);
        expect(bounds).toEqual({ x: 2240, y: 201, width: 800, height: 599 });
    });

    it("draws nothing over a sliver", () => {
        expect(windowOverlayBounds({ x: 0, y: 0, width: 6, height: 400 }, toDip)).toBeNull();
    });
});
