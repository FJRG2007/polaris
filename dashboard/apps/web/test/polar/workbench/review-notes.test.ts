import { describe, expect, it } from "vitest";
import * as notes from "@/lib/agents/review-notes";

const note = { path: "a.ts", line: 3, side: "old" as const, code: "x", body: "why?" };

describe("kept review notes", () => {
    it("reads back what is still a comment and drops the rest", () => {
        expect(notes.parseNotes(JSON.stringify([note, { path: "" }, 4]))).toEqual([note]);
        expect(notes.parseNotes("{}")).toEqual([]);
        expect(notes.parseNotes("nonsense")).toEqual([]);
    });

    it("copies each one under its place", () => {
        expect(notes.notesText([note, { ...note, side: "new", body: "ok" }])).toBe(
            "a.ts:3 (-)\nwhy?\n\na.ts:3\nok"
        );
        expect(notes.notesText([{ ...note, side: "new", start: 1 }])).toBe("a.ts:1-3\nwhy?");
    });
});
