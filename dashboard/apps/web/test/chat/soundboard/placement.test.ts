/**
 * Where the soundboard picker opens: under its button, the way Discord's does,
 * flipping above only when the room below cannot hold a usable grid.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/(app)/chat/soundboard-actions", () => ({
    favoriteSoundAction: vi.fn(),
    playSoundAction: vi.fn(),
    stopSoundAction: vi.fn()
}));

const { placeSoundboard } = await import("@/app/(app)/chat/soundboard-picker");

const VIEWPORT = { width: 1280, height: 900 };

/** A 36px button with its top edge at `top`, centered at `x`. */
function button(top: number, x = 640) {
    return { left: x - 18, width: 36, top, bottom: top + 36 };
}

describe("soundboard placement", () => {
    it("opens downward from a control bar with room under it, like the docked call band", () => {
        const at = placeSoundboard(button(300), VIEWPORT);
        expect(at.top).toBe(344);
        expect(at.bottom).toBeUndefined();
        expect(at.maxHeight).toBe(420);
    });

    it("still opens downward when there is more room above but enough below", () => {
        const at = placeSoundboard(button(600), VIEWPORT);
        expect(at.top).toBe(644);
        // Capped to what is left, and the grid scrolls inside it.
        expect(at.maxHeight).toBe(900 - 636 - 16);
    });

    it("flips above only when the room below cannot hold the grid", () => {
        const at = placeSoundboard(button(830), VIEWPORT);
        expect(at.top).toBeUndefined();
        expect(at.bottom).toBe(900 - 830 + 8);
        expect(at.maxHeight).toBe(420);
    });

    it("counts the desktop app's title bar out of the room above", () => {
        const short = { width: 1280, height: 400 };
        expect(placeSoundboard(button(330), short).bottom).toBe(400 - 330 + 8);
        const at = placeSoundboard(button(330), short, 340);
        expect(at.bottom).toBeUndefined();
        expect(at.top).toBe(374);
    });

    it("slides sideways to stay inside the window", () => {
        expect(placeSoundboard(button(300, 20), VIEWPORT).left).toBe(8);
        const right = placeSoundboard(button(300, 1270), VIEWPORT);
        expect(right.left + right.width).toBe(1280 - 8);
    });

    it("narrows to a phone's width", () => {
        const at = placeSoundboard(button(300, 180), { width: 360, height: 740 });
        expect(at.width).toBe(344);
        expect(at.left).toBe(8);
    });
});
