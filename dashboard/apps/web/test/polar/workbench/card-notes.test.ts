import { describe, expect, it } from "vitest";
import * as bench from "@/lib/polar/workbench/layout";

describe("what a person keeps about the session cards", () => {
    it("writes a note, trims it, and removes an emptied one", () => {
        const written = bench.setNote(bench.emptyLayout(), "s1", "  ship it  ");
        expect(written.notes).toEqual({ s1: "ship it" });
        expect(bench.setNote(written, "s1", " ").notes).toEqual({});
        expect(bench.parseLayout(written)?.notes).toEqual({ s1: "ship it" });
    });

    it("keeps a bounded number of notes", () => {
        let layout = bench.emptyLayout();
        for (let at = 0; at <= bench.NOTES_MOST; at++) layout = bench.setNote(layout, `s${at}`, "n");
        expect(Object.keys(layout.notes!)).toHaveLength(bench.NOTES_MOST);
        expect(layout.notes!.s0).toBeUndefined();
    });

    it("hides a part of a card and shows it again", () => {
        const hidden = bench.toggleCardPart(bench.emptyLayout(), "branch");
        expect(hidden.cardHidden).toEqual(["branch"]);
        expect(bench.toggleCardPart(hidden, "branch").cardHidden).toEqual([]);
    });
});
