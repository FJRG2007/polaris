/**
 * The rules evaluator: each matcher decides exactly, and anything it cannot
 * read fails rather than passes.
 */

import { verdictOf } from "@/lib/rules/report";
import { describe, expect, it, vi } from "vitest";
import { parseRules, rulesInstructions, rulesSchema, type Rule } from "@polaris/core";
import { evaluateRules, type ChangedFile, type Manifest } from "@/lib/rules/evaluate";

const rule = (fields: Record<string, unknown>): Rule =>
    rulesSchema.parse([{ id: "r", name: "n", message: "m", action: "block", ...fields }])[0]!;

const file = (path: string, added: string[] = [], more: Partial<ChangedFile> = {}): ChangedFile => ({
    path,
    status: "modified",
    additions: added.length,
    deletions: 0,
    patch: added.length ? `@@ -1,0 +1,${added.length} @@\n${added.map((row) => `+${row}`).join("\n")}` : null,
    ...more
});

const run = (one: Rule, files: ChangedFile[], manifests: Record<string, Manifest> = {}) =>
    evaluateRules([one], { files, manifests: new Map(Object.entries(manifests)) });

describe("changed paths", () => {
    const block = rule({ kind: "path", paths: ["*.env", "infra/**"] });

    it("matches a bare name at any depth and both names of a rename", () => {
        expect(run(block, [file("a/b/prod.env", ["x"])])[0]!.where).toEqual(["a/b/prod.env"]);
        const moved = file("docs/x.tf", [], { previousPath: "infra/x.tf", status: "renamed" });
        expect(run(block, [moved])).toHaveLength(1);
        expect(run(block, [file("src/environment.ts", ["x"])])).toEqual([]);
    });

    it("requires a file that is still there", () => {
        const require = rule({ kind: "path", action: "require", paths: ["CHANGELOG.md"] });
        expect(run(require, [file("a.ts", ["x"])])).toHaveLength(1);
        expect(run(require, [file("CHANGELOG.md", [], { status: "removed" })])).toHaveLength(1);
        expect(run(require, [file("CHANGELOG.md", ["x"])])).toEqual([]);
    });
});

describe("patterns in added lines", () => {
    const block = rule({ kind: "pattern", pattern: "console\\.log", paths: ["src/**"] });

    it("names the line and never its text", () => {
        const found = run(block, [file("src/a.ts", ["ok", "console.log(hunter2)"])]);
        expect(found[0]!.where).toEqual(["src/a.ts:2"]);
        expect(verdictOf(found, 1).body).not.toContain("hunter2");
    });

    it("ignores removed lines and files out of scope", () => {
        expect(run(block, [file("test/a.ts", ["console.log(1)"])])).toEqual([]);
        const gone = file("src/a.ts", [], { patch: "@@ -1 +0,0 @@\n-console.log(1)", deletions: 1 });
        expect(run(block, [gone])).toEqual([]);
    });

    it("fails a diff GitHub withheld or cut", () => {
        expect(run(block, [file("src/a.ts", [], { additions: 9 })])[0]!.unreadable).toBe(true);
        expect(run(block, [file("src/a.ts", ["ok"], { additions: 500 })])[0]!.unreadable).toBe(true);
        expect(run(block, [file("src/a.png")])).toEqual([]);
    });

    it("fails a pattern that runs too long", () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const slow = rule({ kind: "pattern", pattern: "^(a+)+$" });
        expect(run(slow, [file("a.ts", [`${"a".repeat(60)}!`])])[0]!.unreadable).toBe(true);
    }, 15_000);

    it("can require a line", () => {
        const require = rule({ kind: "pattern", action: "require", pattern: "Copyright" });
        expect(run(require, [file("a.ts", ["x"])])).toHaveLength(1);
        expect(run(require, [file("a.ts", ["// Copyright"])])).toEqual([]);
    });
});

describe("files changed together", () => {
    const together = rule({
        kind: "together",
        action: "require",
        paths: ["schema.prisma"],
        others: ["**/migrations/**"]
    });

    it("asks for the second only when the first changed", () => {
        expect(run(together, [file("db/schema.prisma", ["x"])])).toHaveLength(1);
        const both = [file("db/schema.prisma", ["x"]), file("db/migrations/1/m.sql", ["y"])];
        expect(run(together, both)).toEqual([]);
        expect(run(together, [file("a.ts", ["x"])])).toEqual([]);
    });
});

describe("size", () => {
    it("counts added and removed lines", () => {
        const size = rule({ kind: "size", maxLines: 3 });
        expect(run(size, [file("a", ["1", "2"], { deletions: 2 })])).toHaveLength(1);
        expect(run(size, [file("a", ["1", "2", "3"])])).toEqual([]);
    });
});

describe("new dependencies", () => {
    const banned = rule({ kind: "dependency", names: ["left-pad", "@evil/*", "Py_Yaml"] });
    const json = (deps: Record<string, string>) => JSON.stringify({ dependencies: deps });
    const manifest = (before: string | null, after: string) =>
        run(banned, [file("package.json", ["x"])], { "package.json": { before, after } });

    it("finds one added, also behind an alias, and not one already there", () => {
        expect(manifest(json({}), json({ "left-pad": "1" }))).toHaveLength(1);
        expect(manifest(json({}), json({ pad: "npm:left-pad@1" }))).toHaveLength(1);
        expect(manifest(json({}), json({ "@evil/x": "1" }))).toHaveLength(1);
        expect(manifest(json({ "left-pad": "1" }), json({ "left-pad": "2" }))).toEqual([]);
    });

    it("reads requirements the way pip does and scans what it cannot parse", () => {
        const found = run(banned, [file("requirements.txt", ["x"])], {
            "requirements.txt": { before: null, after: "py-yaml==6\n" }
        });
        expect(found).toHaveLength(1);
        expect(run(banned, [file("Cargo.toml", ['left-pad = "1"'])])).toHaveLength(1);
    });

    it("fails a manifest it cannot read", () => {
        expect(manifest(null, "{")[0]!.unreadable).toBe(true);
        expect(run(banned, [file("package.json", ["x"])])[0]!.unreadable).toBe(true);
    });
});

describe("the stored list", () => {
    it("throws on anything that is not rules", () => {
        expect(parseRules(null)).toEqual([]);
        expect(() => parseRules("{")).toThrow();
        expect(() => parseRules('[{"kind":"nope"}]')).toThrow();
    });

    it("refuses an action a matcher cannot mean, and a pattern that does not compile", () => {
        expect(() => rule({ kind: "size", action: "require", maxLines: 1 })).toThrow();
        expect(() => rule({ kind: "pattern", pattern: "(" })).toThrow();
    });

    it("is told to the model too", () => {
        expect(rulesInstructions([])).toBe("");
        expect(rulesInstructions([rule({ kind: "path", paths: ["a"] })])).toContain("Must not change");
    });
});
