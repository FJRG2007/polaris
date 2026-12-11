/**
 * An edit drawn as a diff: hunks with three lines of context, numbered on
 * both sides; a patch read whether it is a unified diff or Codex's envelope;
 * and a change too large to compare or to draw cut rather than allowed to
 * freeze the page.
 */

import { describe, expect, it } from "vitest";
import { COMPARE_MOST, DIFF_LINES_MOST, diffEdits, diffTexts, looksLikePatch, parsePatch } from "@/lib/polar/action-diff";

const lines = (n: number, prefix = "line") => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join("\n");

describe("diffTexts", () => {
    it("marks the changed line and keeps three lines of context around it", () => {
        const before = lines(20);
        const after = before.replace("line 10", "line ten");
        const diff = diffTexts(before, after);
        expect(diff.added).toBe(1);
        expect(diff.removed).toBe(1);
        const kinds = diff.lines.map((line) => line.kind);
        expect(kinds).toEqual(["hunk", "ctx", "ctx", "ctx", "del", "add", "ctx", "ctx", "ctx"]);
        const removed = diff.lines.find((line) => line.kind === "del")!;
        expect(removed).toMatchObject({ text: "line 10", oldNo: 10, newNo: null });
        const added = diff.lines.find((line) => line.kind === "add")!;
        expect(added).toMatchObject({ text: "line ten", oldNo: null, newNo: 10 });
    });

    it("starts a new hunk for a change far from the last", () => {
        const before = lines(40);
        const after = before.replace("line 5", "five").replace("line 35", "thirty-five");
        expect(diffTexts(before, after).lines.filter((line) => line.kind === "hunk")).toHaveLength(2);
    });

    it("draws a new file as every line added", () => {
        const diff = diffTexts("", "a\nb\nc\n");
        expect(diff.added).toBe(3);
        expect(diff.removed).toBe(0);
    });

    it("has nothing to draw when nothing changed", () => {
        expect(diffTexts("same\n", "same\n").lines).toEqual([]);
    });

    it("replaces a middle too large to compare instead of comparing it", () => {
        const size = Math.ceil(Math.sqrt(COMPARE_MOST)) + 50;
        const started = performance.now();
        const diff = diffTexts(lines(size, "old"), lines(size, "new"));
        expect(performance.now() - started).toBeLessThan(1_500);
        expect(diff.removed).toBe(size);
        expect(diff.added).toBe(size);
    });

    it("draws at most its limit of lines and counts the rest", () => {
        const diff = diffTexts("", lines(DIFF_LINES_MOST + 500));
        expect(diff.lines).toHaveLength(DIFF_LINES_MOST);
        expect(diff.cut).toBe(501);
        expect(diff.added).toBe(DIFF_LINES_MOST + 500);
    });

    it("joins a multi-edit's replacements, counting each", () => {
        const diff = diffEdits([
            { before: "a", after: "b" },
            { before: "c", after: "d\ne" }
        ]);
        expect(diff.added).toBe(3);
        expect(diff.removed).toBe(2);
    });
});

describe("parsePatch", () => {
    const unified = [
        "diff --git a/src/a.ts b/src/a.ts",
        "index 1234567..89abcde 100644",
        "--- a/src/a.ts",
        "+++ b/src/a.ts",
        "@@ -10,3 +10,3 @@ function a()",
        " keep",
        "-old",
        "+new",
        " keep"
    ].join("\n");

    it("reads a unified diff's file, hunk and numbered lines", () => {
        const diff = parsePatch(unified);
        expect(diff.lines[0]).toMatchObject({ kind: "file", text: "src/a.ts" });
        expect(diff.lines.filter((line) => line.kind === "file")).toHaveLength(1);
        expect(diff.lines[1]).toMatchObject({ kind: "hunk", oldNo: 10, newNo: 10, text: "function a()" });
        expect(diff.lines.find((line) => line.kind === "del")).toMatchObject({ text: "old", oldNo: 11 });
        expect(diff.lines.find((line) => line.kind === "add")).toMatchObject({ text: "new", newNo: 11 });
        expect(looksLikePatch(unified)).toBe(true);
    });

    it("reads Codex's envelope", () => {
        const codex = ["*** Begin Patch", "*** Update File: src/b.ts", "@@", "-x", "+y", "*** End Patch"].join("\n");
        const diff = parsePatch(codex);
        expect(diff.lines[0]).toMatchObject({ kind: "file", text: "src/b.ts" });
        expect(diff.added).toBe(1);
        expect(diff.removed).toBe(1);
        expect(looksLikePatch(codex)).toBe(true);
    });

    it("is not fooled by prose with a plus in it", () => {
        expect(looksLikePatch("The file has been updated.\n+ one more thing")).toBe(false);
    });

    it("reads a patch cut short where it was cut", () => {
        const diff = parsePatch(unified.slice(0, unified.length - 8));
        expect(diff.lines.some((line) => line.kind === "add")).toBe(true);
    });
});
