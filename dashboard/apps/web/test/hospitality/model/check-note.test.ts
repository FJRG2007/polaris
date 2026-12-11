/**
 * The note on the whole check: who it is for, read back safely from a stored
 * row, and which tickets print it - every station, or only the kitchen's or
 * the bar's.
 */

import { describe, expect, it } from "vitest";
import { orderNoteInput } from "@polaris-app/hospitality/src/model/order-schemas";
import { noteFor, noteReaches, readNoteTarget } from "@polaris-app/hospitality/src/model/check-note";

const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";

describe("hospitality check note", () => {
    it("reads an unknown or missing target as everyone", () => {
        expect(readNoteTarget("kitchen")).toBe("kitchen");
        expect(readNoteTarget("bar")).toBe("bar");
        expect(readNoteTarget("all")).toBe("all");
        for (const raw of [null, undefined, "", "KITCHEN", "terrace"]) expect(readNoteTarget(raw)).toBe("all");
    });

    it("reaches a ticket only for a station of the kind it is for", () => {
        expect(noteReaches("all", [])).toBe(true);
        expect(noteReaches("kitchen", ["kitchen", "bar"])).toBe(true);
        expect(noteReaches("kitchen", ["bar"])).toBe(false);
        expect(noteReaches("bar", ["bar"])).toBe(true);
        expect(noteReaches("bar", [null])).toBe(false);
    });

    it("prints the note on its station's ticket, nothing on another's, and nothing when there is none", () => {
        expect(noteFor("Birthday at 4", "kitchen", ["kitchen"])).toBe("Birthday at 4");
        expect(noteFor("Birthday at 4", "kitchen", ["bar"])).toBe("");
        expect(noteFor("Birthday at 4", "all", ["bar"])).toBe("Birthday at 4");
        expect(noteFor("", "all", ["kitchen"])).toBe("");
    });

    it("validates the note: trimmed, at most 200 characters, a known target", () => {
        expect(orderNoteInput.parse({ orderId: ORDER, note: "  Mains together  ", target: "bar" }).note).toBe("Mains together");
        expect(orderNoteInput.safeParse({ orderId: ORDER, note: "x".repeat(200), target: "all" }).success).toBe(true);
        expect(orderNoteInput.safeParse({ orderId: ORDER, note: "x".repeat(201), target: "all" }).success).toBe(false);
        expect(orderNoteInput.safeParse({ orderId: ORDER, note: "ok", target: "terrace" }).success).toBe(false);
        expect(orderNoteInput.safeParse({ orderId: "nope", note: "ok", target: "all" }).success).toBe(false);
    });
});
