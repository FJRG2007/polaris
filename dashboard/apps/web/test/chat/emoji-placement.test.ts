/**
 * Where the emoji picker's panel opens: above its button when there is room
 * for a usable panel there, below otherwise - and the desktop app's title bar
 * is not room above.
 */

import { describe, expect, it } from "vitest";
import { placeEmojiPanel } from "@/app/(app)/chat/emoji-placement";

const VIEW = { width: 1280, height: 800 };

function button(top: number, left = 100) {
    return { left, top, bottom: top + 32 };
}

describe("placing the emoji panel", () => {
    it("opens above a button at the bottom of the window", () => {
        const at = placeEmojiPanel(button(700), VIEW);
        expect(at.bottom).toBe(800 - 700 + 8);
        expect(at.maxHeight).toBe(400);
    });

    it("opens below when there is no usable room above", () => {
        const at = placeEmojiPanel(button(100), VIEW);
        expect(at.top).toBe(140);
        expect(at.bottom).toBeUndefined();
    });

    it("counts the desktop app's title bar out of the room above", () => {
        const short = { width: 1280, height: 520 };
        const browser = placeEmojiPanel(button(240), short);
        expect(browser.bottom).toBe(520 - 240 + 8);
        expect(browser.maxHeight).toBe(224);
        const app = placeEmojiPanel(button(240), short, 40);
        expect(app.bottom).toBeUndefined();
        expect(app.top).toBe(280);
        expect(app.maxHeight).toBe(520 - 272 - 16);
    });

    it("never hangs off the right edge", () => {
        const at = placeEmojiPanel(button(700, 1200), VIEW);
        expect(at.left + 320).toBeLessThanOrEqual(1280 - 8);
    });
});
