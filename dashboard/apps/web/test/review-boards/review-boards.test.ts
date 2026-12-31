import { stackOf } from "@/lib/review-boards/stack";
import { describe, expect, it } from "vitest";
import { structuralDiff } from "@/lib/review-boards/diff/structural";
import { lensRanges, rowInRanges } from "@/lib/review-boards/lenses";
import { isRepoPath, parseAnchor } from "@/lib/review-boards/anchors";
import { applyEdits, outlineOf, searchBlocks, selectionsOf, BoardInputError } from "@/lib/review-boards/document";
import { blockEnd, classifyFile, foldRows, globMatches, summaryCandidates, DEFAULT_DIFF_SETTINGS } from "@/lib/review-boards/diff/shape";

const add = (block: unknown) => ({ op: "insert" as const, block });

describe("anchors", () => {
    it("reads one side and across sides", () => {
        expect(parseAnchor("head/src/a.ts#L3-L9")).toEqual({
            file: "src/a.ts",
            start: { side: "head", line: 3 },
            end: { side: "head", line: 9 }
        });
        expect(parseAnchor("diff/a.ts#L8-R9")?.end).toEqual({ side: "head", line: 9 });
    });
    it("refuses paths that leave the repository and backwards ranges", () => {
        for (const bad of ["head/../x#L1", "head//etc#L1", "head/a#L9-L3", "diff/a#L1-L2", "a.ts#L1"])
            expect(parseAnchor(bad)).toBeNull();
        expect(isRepoPath("C:/x")).toBe(false);
    });
});

describe("board document", () => {
    it("gives ids, draws a diagram one unit at a time and moves blocks", () => {
        const first = applyEdits(
            [],
            [
                add({ type: "section", title: "Why", children: [] }),
                add({ type: "flow_diagram", title: "F", nodes: [{ key: "a" }], edges: [] })
            ],
            1
        );
        const [section, flow] = first.blocks;
        const next = applyEdits(
            first.blocks,
            [
                { op: "draw", id: flow!.id!, node: { key: "b" } },
                { op: "draw", id: flow!.id!, edge: { from: "a", to: "b" } },
                { op: "move", id: flow!.id!, into: section!.id }
            ],
            first.next
        );
        expect(next.blocks).toHaveLength(1);
        expect(JSON.stringify(next.blocks)).toContain('"to":"b"');
        expect(first.blocks).toHaveLength(2);
    });
    it("applies all edits or none", () => {
        expect(() =>
            applyEdits(
                [],
                [
                    add({ type: "divider" }),
                    add({ type: "sequence", title: "S", actors: { a: "A" }, steps: [{ from: "a", to: "z", label: "x", explanation: "y" }] })
                ],
                1
            )
        ).toThrow(BoardInputError);
    });
    it("refuses to move a section into itself", () => {
        const made = applyEdits([], [add({ type: "section", title: "A", children: [] })], 1);
        expect(() => applyEdits(made.blocks, [{ op: "move", id: "b1", into: "b1" }], 2)).toThrow(BoardInputError);
    });
    it("outlines headings with unique anchors, searches and collects sources", () => {
        const { blocks } = applyEdits(
            [],
            [
                add({ type: "markdown", markdown: "# Retry path\n```\n# not one\n```\n[c](whiteboard:source/head/a.ts#L2)" }),
                add({ type: "section", title: "Retry path", children: [] })
            ],
            1
        );
        expect(outlineOf(blocks).map((i) => i.anchor)).toEqual(["retry-path", "retry-path-2"]);
        expect(searchBlocks(blocks, "rtry")).toContain("b1");
        expect(searchBlocks(blocks, "zebra")).toEqual([]);
        expect(selectionsOf(blocks)[0]?.file).toBe("a.ts");
    });
});

describe("structural diff", () => {
    const kinds = (base: string, head: string, path = "a.ts") =>
        structuralDiff(base, head, path).filter((row) => row.kind !== "same");

    it("sees no change in a reflow", () => {
        expect(kinds("f(a, b);\n", "f(\n    a,\n    b\n);\n")).toEqual([]);
    });
    it("marks only the changed token", () => {
        const [row] = kinds("const x = load(1);\n", "const x = load(2);\n");
        expect(row).toMatchObject({ kind: "changed", base: 1, head: 1, headSpans: [{ start: 15, end: 16 }] });
    });
    it("keeps every line of both sides exactly once", () => {
        const base = "a()\nb()\n\nc()\n";
        const head = "a()\nif (x) {\n    b()\n}\nd()\n";
        const rows = structuralDiff(base, head, "a.js");
        expect(rows.flatMap((r) => (r.base ? [r.base] : []))).toEqual([1, 2, 3, 4]);
        expect(rows.flatMap((r) => (r.head ? [r.head] : []))).toEqual([1, 2, 3, 4, 5]);
    });
    it("treats indentation as meaning in Python", () => {
        expect(kinds("if a:\n    b()\nc()\n", "if a:\n    b()\n    c()\n", "a.py")).not.toEqual([]);
    });
    it("handles new and deleted files", () => {
        expect(kinds("", "a\nb\n").map((r) => r.kind)).toEqual(["added", "added"]);
        expect(kinds("a\n", "").map((r) => r.kind)).toEqual(["removed"]);
    });
});

describe("diff shaping", () => {
    it("matches globs", () => {
        expect(globMatches("*.lock", "a/b/yarn.lock")).toBe(true);
        expect(globMatches("src/**/*.ts", "src/a.ts")).toBe(true);
        expect(globMatches("src/*.ts", "src/a/b.ts")).toBe(false);
    });
    it("hides generated and vendored files unless a rule shows them", () => {
        const file = { path: "vendor/x.go", status: "modified" as const, head: "package x" };
        expect(classifyFile(file, DEFAULT_DIFF_SETTINGS).hidden).toBe(true);
        expect(
            classifyFile(file, { ...DEFAULT_DIFF_SETTINGS, pathRules: [{ pattern: "vendor/**", action: "show" }] }).hidden
        ).toBe(false);
        expect(classifyFile({ path: "a.ts", status: "added", head: "// @generated\n" }, DEFAULT_DIFF_SETTINGS).tags).toContain(
            "generated"
        );
    });
    it("folds unchanged runs, test bodies and deleted bodies without overlap", () => {
        const body = Array.from({ length: 8 }, (_, i) => `    step${i}();`).join("\n");
        const filler = Array.from({ length: 20 }, (_, i) => `const k${i} = ${i};`).join("\n");
        const base = `${filler}\nfunction gone() {\n${body}\n}\n`;
        const head = `${filler}\nit("works", () => {\n${body.replace(/step/g, "check")}\n});\n`;
        const rows = structuralDiff(base, head, "a.test.ts");
        const folds = foldRows(rows, base, head, DEFAULT_DIFF_SETTINGS);
        expect(folds.map((f) => f.reason)).toContain("context");
        expect(folds.map((f) => f.reason)).toContain("test");
        folds.forEach((fold, i) => expect(i === 0 || fold.from > folds[i - 1]!.to).toBe(true));
    });
    it("finds where blocks end", () => {
        expect(blockEnd(["def f():", "    a", "    b", "c"], 0)).toBe(2);
        expect(blockEnd(["function f() {", "  g('}')", "}", "x"], 0)).toBe(2);
    });
    it("picks only large new functions for summaries", () => {
        const head = `function big() {\n${"  x();\n".repeat(50)}}\nfunction small() {\n}\n`;
        const rows = structuralDiff("", head, "a.ts");
        expect(summaryCandidates(rows, head, 40)).toEqual([{ start: 1, end: 52 }]);
    });
});

describe("lenses and stacks", () => {
    it("selects whole files or ranges", () => {
        const lens = {
            id: "l",
            title: "t",
            targets: [{ kind: "ranges" as const, sources: ["head/a.ts#L2-L3"] }]
        };
        const ranges = lensRanges(lens, "a.ts");
        expect(ranges).not.toBeNull();
        expect(lensRanges(lens, "b.ts")).toBeNull();
        expect(rowInRanges({ kind: "added", head: 3 }, ranges as never)).toBe(true);
    });
    it("orders a stack from its base, from any member, and survives a cycle", () => {
        const pulls = [
            { number: 3, title: "c", base: "b", head: "c" },
            { number: 1, title: "a", base: "main", head: "a" },
            { number: 2, title: "b", base: "a", head: "b" },
            { number: 9, title: "other", base: "main", head: "z" }
        ];
        expect(stackOf(pulls, 3).map((p) => p.number)).toEqual([1, 2, 3]);
        expect(
            stackOf(
                [
                    { number: 1, title: "", base: "b", head: "a" },
                    { number: 2, title: "", base: "a", head: "b" }
                ],
                1
            ).length
        ).toBe(2);
    });
});
