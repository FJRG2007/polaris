import { describe, expect, it } from "vitest";
import { expandMatrix } from "@/lib/runners/engine/matrix";
import { readWorkflow } from "@/lib/runners/engine/workflow";
import { triggers, type TriggerEvent } from "@/lib/runners/engine/triggers";
import { condition, evaluate, interpolate, type Value } from "@/lib/runners/engine/expressions";

const values: Record<string, Value> = {
    github: { ref: "refs/heads/main", event_name: "push", event: { labels: [{ name: "a" }, { name: "b" }] } },
    matrix: { node: 22 }
};
const eval_ = (source: string) => evaluate(source, { values });

describe("expressions", () => {
    it("compares the way workflows do", () => {
        expect(eval_("github.ref == 'REFS/HEADS/MAIN'")).toBe(true);
        expect(eval_("null == 0 && true == 1 && '' == 0")).toBe(true);
        expect(eval_("'abc' == 0")).toBe(false);
        expect(eval_("matrix.node > '20'")).toBe(true);
        expect(eval_("github.missing.deeper || 'fallback'")).toBe("fallback");
        expect(eval_("!(1 < 2) || 3 >= 3")).toBe(true);
    });

    it("has the functions, filters and interpolation", () => {
        expect(eval_("contains(github.event.labels.*.name, 'B')")).toBe(true);
        expect(eval_("join(github.event.labels.*.name, '+')")).toBe("a+b");
        expect(eval_("format('{{{0}}} it''s', matrix.node)")).toBe("{22} it's");
        expect(eval_("fromJSON('[1,2]')[1]")).toBe(2);
        expect(interpolate("node ${{ matrix.node }}", { values })).toBe("node 22");
        expect(interpolate("${{ matrix.node }}", { values })).toBe(22);
        expect(interpolate("${{ format('}}') }}", { values })).toBe("}");
    });

    it("applies success() to a condition that names no status", () => {
        const failed = { values, status: { failed: true, cancelled: false } };
        expect(condition("github.event_name == 'push'", failed)).toBe(false);
        expect(condition("failure()", failed)).toBe(true);
        expect(condition("${{ always() && matrix.node == 22 }}", failed)).toBe(true);
        expect(condition(undefined, failed)).toBe(false);
    });

    it("refuses what it does not know", () => {
        for (const source of ["hashFiles('a')", "secrets.X", "constructor()", "1 +", "github.ref ==", "a b"]) {
            expect(() => eval_(source), source).toThrow();
        }
        expect(eval_("github.constructor")).toBeNull();
    });
});

describe("matrix", () => {
    it("follows GitHub's include example", () => {
        const combos = expandMatrix({
            fruit: ["apple", "pear"],
            animal: ["cat", "dog"],
            include: [
                { color: "green" },
                { color: "pink", animal: "cat" },
                { fruit: "apple", shape: "circle" },
                { fruit: "banana" },
                { fruit: "banana", animal: "cat" }
            ]
        });
        expect(combos).toEqual([
            { fruit: "apple", animal: "cat", color: "pink", shape: "circle" },
            { fruit: "apple", animal: "dog", color: "green", shape: "circle" },
            { fruit: "pear", animal: "cat", color: "pink" },
            { fruit: "pear", animal: "dog", color: "green" },
            { fruit: "banana" },
            { fruit: "banana", animal: "cat" }
        ]);
    });

    it("excludes on a partial match and stops at the ceiling", () => {
        expect(expandMatrix({ a: [1, 2], b: [1, 2], exclude: [{ a: 1 }] })).toHaveLength(2);
        const many = Array.from({ length: 20 }, (_, at) => at);
        expect(() => expandMatrix({ a: many, b: many })).toThrow();
    });
});

describe("triggers", () => {
    const push = (ref: string, files: string[] | null = ["src/a.ts"]): TriggerEvent => ({ name: "push", ref, files });

    it("weighs branches, tags and paths", () => {
        const on = { push: { branches: ["main", "releases/**", "!releases/**-alpha"], paths: ["src/**"] } };
        expect(triggers(on, push("refs/heads/main"))).toBe(true);
        expect(triggers(on, push("refs/heads/releases/1/2"))).toBe(true);
        expect(triggers(on, push("refs/heads/releases/1-alpha"))).toBe(false);
        expect(triggers(on, push("refs/heads/main", ["docs/a.md"]))).toBe(false);
        expect(triggers(on, push("refs/heads/main", null))).toBe(true);
        expect(triggers(on, push("refs/tags/v1"))).toBe(false);
        expect(triggers({ push: { "paths-ignore": ["**.md"] } }, push("refs/heads/x", ["a.md", "d/b.md"]))).toBe(false);
        expect(triggers({ push: { tags: ["v*"] } }, push("refs/heads/main"))).toBe(false);
    });

    it("limits pull requests to the default activities", () => {
        const pr = (action: string): TriggerEvent => ({ name: "pull_request", ref: "main", action, files: [] });
        expect(triggers("pull_request", pr("opened"))).toBe(true);
        expect(triggers(["push", "pull_request"], pr("closed"))).toBe(false);
        expect(triggers({ pull_request: { types: ["closed"] } }, pr("closed"))).toBe(true);
    });
});

describe("reading a workflow", () => {
    it("orders jobs by what they need", () => {
        const read = readWorkflow(`
on: push
jobs:
  deploy:
    needs: [build]
    runs-on: ubuntu-latest
    steps: [{ run: "true" }]
  build:
    runs-on: ubuntu-latest
    steps: [{ uses: actions/checkout@v7 }]
`);
        expect("workflow" in read && read.workflow.jobs.map((job) => job.id)).toEqual(["build", "deploy"]);
    });

    it("says every reason it will not run a file", () => {
        const read = readWorkflow(`
on: push
permissions: { id-token: write }
jobs:
  a: { uses: ./.github/workflows/b.yml }
  b:
    runs-on: windows-latest
    services: { db: { image: postgres } }
    snapshot: x
    steps: [{ run: "true" }]
`);
        expect("refusals" in read && read.refusals.map((entry) => entry.code).sort()).toEqual(
            ["key", "oidc", "reusable", "runsOn", "services"].sort()
        );
    });

    it("refuses a loop, an unknown need and broken YAML", () => {
        const loop = "on: push\njobs:\n  a: { needs: a, runs-on: ubuntu-latest, steps: [{ run: x }] }\n";
        for (const text of [loop, "on: [push\n", "jobs: {}"]) expect("refusals" in readWorkflow(text)).toBe(true);
    });
});
