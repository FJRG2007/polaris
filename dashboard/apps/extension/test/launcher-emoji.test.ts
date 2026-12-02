// @vitest-environment jsdom

/**
 * Emoji & Symbols in the on-page launcher: the palette's catalog found in any
 * language, the grid's arrow keys, and the tile put only into a field that
 * takes text - never a password field.
 */

import { describe, expect, it, vi } from "vitest";
import * as emoji from "@/lib/launcher-emoji";

describe("launcher emoji", () => {
    it("finds a tile by its English or Spanish words, and by itself", () => {
        expect(emoji.findEmoji("thumbs up").map((tile) => tile.char)).toContain("👍");
        expect(emoji.findEmoji("corazón").length).toBeGreaterThan(0);
        expect(emoji.findEmoji("👍")[0]?.char).toBe("👍");
        expect(emoji.emojiName(emoji.findEmoji("👍")[0]!, "es-ES").length).toBeGreaterThan(0);
    });

    it("moves through the grid by rows and stays inside it", () => {
        expect(emoji.stepTile("ArrowRight", 0, 20)).toBe(1);
        expect(emoji.stepTile("ArrowDown", 2, 20)).toBe(10);
        expect(emoji.stepTile("ArrowDown", 15, 20)).toBe(19);
        expect(emoji.stepTile("ArrowUp", 3, 20)).toBe(3);
        expect(emoji.stepTile("ArrowLeft", 0, 20)).toBe(0);
        expect(emoji.stepTile("Enter", 0, 20)).toBeNull();
        expect(emoji.stepTile("ArrowDown", 0, 0)).toBeNull();
    });

    it("inserts into a text field and never into a password field", () => {
        const insert = vi.fn(() => true);
        document.execCommand = insert as unknown as typeof document.execCommand;
        const text = document.createElement("input");
        const secret = document.createElement("input");
        secret.type = "password";
        document.body.append(text, secret);
        expect(emoji.insertInto(text, "👍")).toBe(true);
        expect(insert).toHaveBeenCalledWith("insertText", false, "👍");
        insert.mockClear();
        expect(emoji.insertInto(secret, "👍")).toBe(false);
        expect(emoji.insertInto(null, "👍")).toBe(false);
        expect(insert).not.toHaveBeenCalled();
    });
});
