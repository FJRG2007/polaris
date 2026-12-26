/**
 * How the list of runs reads: why each failure happened and what fixes it, and
 * failures in a row with the same cause folded into one line.
 */

import { describe, expect, it } from "vitest";
import {
    groupRuns,
    runCause,
    runDuration,
    runFix,
    runTarget,
    type ReviewRun
} from "@/lib/code-review/run-list";

let made = 0;
const run = (over: Partial<ReviewRun> = {}): ReviewRun => ({
    id: `run-${(made += 1)}`,
    repoId: "repo-1",
    repoFullName: "acme/app",
    trigger: "pr.opened",
    execution: "server",
    poolName: null,
    state: "succeeded",
    model: "Fixture Model",
    accountName: null,
    provider: { name: "OpenRouter", topUpUrl: null },
    number: 7,
    isPull: true,
    title: "Add the export button",
    githubRunId: null,
    createdAt: "2026-12-22T10:00:00.000Z",
    startedAt: null,
    finishedAt: null,
    failureKind: null,
    error: null,
    gateSteps: [],
    ...over
});
const broke = (over: Partial<ReviewRun> = {}) =>
    run({ state: "failed", failureKind: "provider-billing", ...over });

describe("why a run failed", () => {
    it.each([
        ["provider-billing", "credit", "credit"],
        ["api-key", "key", "key"],
        ["model-not-found", "model", "model"],
        ["context", "context", "model"],
        ["rate-ceiling", "busy", "retry"],
        ["hang", "stuck", "retry"],
        ["a-kind-from-a-newer-runtime", "other", "retry"]
    ])("%s reads as %s and is fixed by %s", (failureKind, cause, fix) => {
        expect(runCause(broke({ failureKind }))).toBe(cause);
        expect(runFix(cause as never)).toBe(fix);
    });

    it("reads a run from before failures were classified by its message", () => {
        const error = "**Your `openrouter` account is out of credit.**";
        expect(runCause(broke({ failureKind: null, error }))).toBe("credit");
        expect(runCause(run({ error }))).toBeNull();
    });
});

describe("failures in a row", () => {
    it("fold into one line when they are the same problem", () => {
        const runs = [run(), broke(), broke({ repoFullName: "acme/api" }), broke(), run()];
        const entries = groupRuns(runs, new Set());
        expect(entries.map((entry) => entry.kind)).toEqual(["run", "group", "run"]);
        expect(entries[1]).toMatchObject({ count: 3, open: false, more: false, id: runs[3]!.id });
    });

    it("stay apart when the cause, the provider or the run between them differs", () => {
        const other = { name: "Anthropic", topUpUrl: null };
        const runs = [broke(), broke({ provider: other }), run(), broke({ provider: other })];
        expect(groupRuns(runs, new Set()).every((entry) => entry.kind === "run")).toBe(true);
        const unknown = [
            broke({ failureKind: "unknown", error: "one" }),
            broke({ failureKind: "unknown", error: "two" })
        ];
        expect(groupRuns(unknown, new Set())).toHaveLength(2);
    });

    it("stay open while newer ones arrive, and say when there may be more", () => {
        const runs = [broke(), broke()];
        const id = runs[1]!.id;
        expect(groupRuns([broke(), ...runs], new Set([id]))).toHaveLength(4);
        expect(groupRuns(runs, new Set(), true)[0]).toMatchObject({ more: true });
        // An older page read in below does not close it either.
        expect(groupRuns([...runs, broke()], new Set([id]))[0]).toMatchObject({ open: true });
    });
});

describe("one run", () => {
    it("links to its pull request, its issue or the repository", () => {
        expect(runTarget(run())).toBe("https://github.com/acme/app/pull/7");
        expect(runTarget(run({ isPull: false }))).toBe("https://github.com/acme/app/issues/7");
        expect(runTarget(run({ number: null }))).toBe("https://github.com/acme/app");
    });

    it("lasts from its start to its end, or to now while it goes", () => {
        const startedAt = "2026-12-22T10:00:00.000Z";
        const now = Date.parse("2026-12-22T10:05:00.000Z");
        expect(runDuration({ startedAt: null, finishedAt: null }, now)).toBeNull();
        expect(runDuration({ startedAt, finishedAt: null }, now)).toBe(300_000);
        const finishedAt = "2026-12-22T10:01:00.000Z";
        expect(runDuration({ startedAt, finishedAt }, now)).toBe(60_000);
    });
});
