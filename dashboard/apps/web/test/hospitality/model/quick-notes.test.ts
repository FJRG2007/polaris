/**
 * One-tap kitchen notes on a line: a tap adds the note, a second tap takes it
 * out, what the waiter typed stays, casing does not matter, the 200-character
 * cap of a line note is never passed, and every note has a label in both
 * languages.
 */

import { describe, expect, it } from "vitest";
import enUS from "@polaris-app/hospitality/messages/en-US/hospitality.json";
import esES from "@polaris-app/hospitality/messages/es-ES/hospitality.json";
import { QUICK_NOTES, hasQuickNote, toggleQuickNote } from "@polaris-app/hospitality/src/model/quick-notes";

describe("hospitality quick notes", () => {
    it("adds after what was typed and takes only itself out again", () => {
        const once = toggleQuickNote("mesa del fondo", "Sin sal");
        expect(once).toBe("mesa del fondo, Sin sal");
        expect(hasQuickNote(once, "sin sal")).toBe(true);
        const twice = toggleQuickNote(toggleQuickNote(once, "Aparte"), "SIN SAL");
        expect(twice).toBe("mesa del fondo, Aparte");
        expect(toggleQuickNote("", "Aparte")).toBe("Aparte");
        expect(toggleQuickNote("Aparte", "Aparte")).toBe("");
    });

    it("never passes the line note's 200-character cap", () => {
        const full = "x".repeat(195);
        expect(toggleQuickNote(full, "Para compartir")).toBe(full);
    });

    it("has a label for every note in both languages", () => {
        for (const key of QUICK_NOTES) {
            expect(enUS.order.quickNote[key]).toBeTruthy();
            expect(esES.order.quickNote[key]).toBeTruthy();
        }
        expect(esES.order.quickNotes).toBe("Notas rápidas");
    });
});
