import { describe, expect, it } from "vitest";
import { conflictsIn, nextConflict, acceptedConflict } from "@/lib/polar/workbench/conflict-marks";

const file = ["a", "<<<<<<< HEAD", "ours", "||||||| base", "old", "=======", "theirs", ">>>>>>> dev", "======="];

describe("conflict markers", () => {
    it("names each line of a whole block and nothing outside it", () => {
        const found = conflictsIn(file.join("\n"));
        expect(found.starts).toEqual([2]);
        expect(found.lines.map((each) => each.part)).toEqual([
            "marker",
            "current",
            "marker",
            "ancestor",
            "marker",
            "incoming",
            "marker"
        ]);
        expect(conflictsIn("<<<<<<< HEAD\nours\n=======\n").lines).toEqual([]);
    });

    it("goes from one to the next and round", () => {
        expect(nextConflict([2, 20], 2, 1)).toBe(20);
        expect(nextConflict([2, 20], 20, 1)).toBe(2);
        expect(nextConflict([2, 20], 2, -1)).toBe(20);
        expect(nextConflict([], 1, 1)).toBeNull();
    });
});

describe("a side taken", () => {
    const text = [
        "a",
        "<<<<<<< HEAD",
        "ours",
        "||||||| base",
        "was",
        "=======",
        "theirs",
        ">>>>>>> other",
        "z"
    ].join("\n");

    it("keeps that side's lines and never the ancestor's", () => {
        expect(acceptedConflict(text, 2, "current")).toEqual({ from: 2, to: 8, lines: ["ours"] });
        expect(acceptedConflict(text, 2, "incoming")?.lines).toEqual(["theirs"]);
        expect(acceptedConflict(text, 2, "both")?.lines).toEqual(["ours", "theirs"]);
        expect(acceptedConflict(text, 3, "both")).toBeNull();
    });
});
