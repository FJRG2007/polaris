// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { placeTooltip } from "../src/lib/title-tooltips";
import { belowWindowControls } from "../src/shell/window-controls";

/** The desktop app's overlay, as Chromium exposes it. */
const overlay = (height: number | null) =>
    Object.defineProperty(navigator, "windowControlsOverlay", {
        configurable: true,
        value: height === null ? undefined : { visible: true, getTitlebarAreaRect: () => ({ height }) }
    });

const view = { width: 1200, height: 800 };
const tip = { width: 100, height: 24 };
// A share button just under the 48px header.
const anchor = { top: 60, bottom: 90, left: 1150, width: 30 } as DOMRect;

afterEach(() => overlay(null));

describe("floating layers and the window buttons", () => {
    it("puts a title tooltip below a button when above would be under them", () => {
        expect(placeTooltip(anchor, tip, view).side).toBe("top");
        overlay(47);
        expect(placeTooltip(anchor, tip, view)).toMatchObject({ side: "bottom", top: 96 });
    });

    it("never starts an editor list inside the band", () => {
        expect(belowWindowControls.fn({ y: 10 }).y).toBe(10);
        overlay(47);
        expect(belowWindowControls.fn({ y: 10 }).y).toBe(51);
        expect(belowWindowControls.fn({ y: 300 }).y).toBe(300);
    });
});
