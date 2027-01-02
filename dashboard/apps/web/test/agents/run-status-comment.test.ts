/**
 * The status comment a server review keeps on its pull request.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    run: {} as Record<string, unknown>,
    older: null as Record<string, unknown> | null,
    comments: [] as { id: number; body: string; user: { login: string; type: string } }[],
    status: 200,
    writes: [] as string[],
    files: [] as string[],
    total: 0,
    fileReads: 0,
    publicUrl: null as string | null
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentRun: {
            findUnique: async () => mocks.run,
            findMany: async () => [mocks.run, ...(mocks.older ? [mocks.older] : [])]
        }
    }
}));
vi.mock("@/lib/domain-service", () => ({ publicAppUrl: async () => mocks.publicUrl }));
vi.mock("@/lib/agents/model-catalog", () => ({ getCatalogModel: async () => ({ name: "GPT 9" }) }));
vi.mock("@/lib/github-service", () => ({
    githubAppHandle: async () => "polaris-agi",
    githubAppInstallationToken: async () => "token"
}));

import {
    reportRunRefused,
    reportRunStatus,
    RUN_STATUS_COMMENT_MARK
} from "@/lib/agents/run-status-comment";
import { pullFacts } from "@/lib/agents/run-status-details";

const BASE = "a".repeat(40);
let head = 0;
const body = () => mocks.comments[0]?.body ?? "";

beforeEach(() => {
    head++;
    mocks.run = {
        id: `run-${head}`,
        model: "openai/gpt-9",
        trigger: "pr.opened",
        prompt: null,
        report: null,
        createdAt: new Date(Date.now() - 1000),
        execution: "server",
        prNumber: 7,
        repo: { repoFullName: "acme/app" },
        state: "queued",
        startedAt: null,
        error: null,
        failureKind: null
    };
    mocks.older = null;
    mocks.comments = [];
    mocks.status = 200;
    mocks.writes = [];
    mocks.files = ["src/a.ts"];
    mocks.total = 1;
    mocks.fileReads = 0;
    mocks.publicUrl = null;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
        if (mocks.status !== 200) return new Response("{}", { status: mocks.status });
        if (/\/pulls\/\d+$/.test(url))
            return Response.json({
                head: { sha: head.toString(16).padStart(40, "0"), ref: "feat/<x>" },
                base: { sha: BASE },
                changed_files: mocks.total
            });
        if (url.includes("/files?")) {
            mocks.fileReads++;
            return Response.json(mocks.files.slice(0, 50).map((filename) => ({ filename })));
        }
        if (!init?.method) return Response.json(mocks.comments);
        mocks.writes.push(init.method);
        const { body } = JSON.parse(String(init.body)) as { body: string };
        if (init.method === "POST") {
            mocks.comments.push({
                id: mocks.comments.length + 1,
                body,
                user: { login: "polaris-agi[bot]", type: "Bot" }
            });
        } else {
            mocks.comments.find((row) => url.endsWith(`/${row.id}`))!.body = body;
        }
        return Response.json({});
    });
});

afterEach(() => vi.unstubAllGlobals());

describe("the status comment of a server review", () => {
    it("says queued, then in progress, on one comment", async () => {
        await reportRunStatus("r");
        expect(mocks.comments[0]?.body).toContain("Review queued.");
        mocks.run.state = "running";
        await reportRunStatus("r");
        expect(mocks.writes).toEqual(["POST", "PATCH"]);
        expect(mocks.comments[0]?.body).toContain("Review in progress.");
    });

    it("edits the same comment with why it failed, without the log line", async () => {
        await reportRunStatus("r");
        mocks.run.state = "failed";
        mocks.run.error = "The run stopped before it reported: 429 at /workspace/x";
        await reportRunStatus("r");
        expect(mocks.comments).toHaveLength(1);
        expect(mocks.comments[0]?.body).toContain("Review limit reached");
        expect(mocks.comments[0]?.body).toContain("rate limit");
        expect(mocks.comments[0]?.body).not.toContain("/workspace");
    });

    it("reuses a marked comment, also when two writes overlap", async () => {
        await Promise.all([reportRunStatus("r"), reportRunStatus("r")]);
        expect(mocks.writes).toEqual(["POST"]);
        mocks.run.report = JSON.stringify({ review: { reviewId: 1, hasFindings: false } });
        mocks.run.state = "succeeded";
        await reportRunStatus("r");
        expect(mocks.comments).toHaveLength(1);
        expect(body()).toContain(
            `${RUN_STATUS_COMMENT_MARK}\n**Polaris review**\n\nReview posted.\n\n**Actions**`
        );
    });

    it("never says a review was posted when none was", async () => {
        mocks.run.state = "succeeded";
        await reportRunStatus("r");
        expect(body()).toContain("Review finished. No new review was posted.");
        expect(body()).not.toContain("Review posted.");
    });

    it("does not throw when GitHub refuses", async () => {
        const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
        mocks.status = 500;
        await expect(reportRunStatus("r")).resolves.toBeUndefined();
        expect(logged).toHaveBeenCalled();
        logged.mockRestore();
    });

    it("warns of a plan limit with when the next review is possible", async () => {
        mocks.publicUrl = "https://polaris.example.com";
        const reset = new Date(Date.now() + 28 * 60_000).toISOString();
        mocks.run.state = "failed";
        mocks.run.error = `ChatGPT plan limit reached, resets at ${reset}.`;
        await reportRunStatus("r");
        expect(body()).toContain("> [!WARNING]\n>\n> **Review limit reached**");
        expect(body()).toContain("**Next review available in 28 minutes**");
        expect(body()).toContain("(https://polaris.example.com/polar/settings/usage)");
        expect(body()).not.toContain("resets at");
    });

    it("warns of a rate limit without a time, or a link nobody could open", async () => {
        mocks.run.state = "failed";
        mocks.run.failureKind = "rate-ceiling";
        await reportRunStatus("r");
        expect(body()).toContain("Review limit reached");
        expect(body()).not.toContain("Next review");
        expect(body()).not.toContain("Review usage");
    });

    it("says a refused run, and keeps it over an older run that ends after", async () => {
        mocks.run.createdAt = new Date(Date.now() - 60_000);
        await reportRunRefused("acme/app", 8, {
            kind: "usage-limit",
            resetsAt: Date.now() + 60_000
        });
        expect(body()).toContain("Review limit reached");
        expect(body()).toContain("in 1 minute**");
        expect(body()).not.toContain("Run ID");
        mocks.run.prNumber = 8;
        mocks.run.state = "succeeded";
        await reportRunStatus("r");
        expect(body()).toContain("Review limit reached");
        mocks.run.createdAt = new Date(Date.now() + 1000);
        mocks.run.report = JSON.stringify({ review: { reviewId: 1, hasFindings: false } });
        await reportRunStatus("r");
        expect(body()).toContain("Review posted.");
    });

    it("lists the run, commits and at most 50 files, read once per push", async () => {
        mocks.files = Array.from({ length: 60 }, (_, index) => `src/f${index}.ts`);
        mocks.total = 60;
        await reportRunStatus("r");
        mocks.run.state = "running";
        await reportRunStatus("r");
        expect(mocks.fileReads).toBe(1);
        expect(body()).toContain("- Model: <code>GPT 9</code>");
        expect(body()).toContain(`- Run ID: <code>run-${head}</code>`);
        expect(body()).toContain(`(https://github.com/acme/app/commit/${BASE})`);
        expect(body()).toContain("Files selected for processing: 60");
        expect(body()).toContain("- and 10 more");
        expect(body()).not.toContain("f50.ts");
    });

    it("shows the run's checklist, then what its review found", async () => {
        mocks.run.state = "running";
        mocks.run.report = JSON.stringify({ progress: "- [x] Read the diff\n- [ ] Review" });
        await reportRunStatus("r");
        expect(body()).toContain("- [x] Read the diff\n- [ ] Review");
        mocks.run.state = "succeeded";
        mocks.run.report = JSON.stringify({
            review: {
                reviewId: 42,
                hasFindings: true,
                summary: "Adds a status comment.",
                walkthrough: [{ path: "src/a.ts", summary: "New writer" }],
                effort: 3,
                risk: 2,
                titleCheck: { passed: true, explanation: "Names the change" },
                descriptionCheck: { passed: false, explanation: "No tests listed" }
            }
        });
        await reportRunStatus("r");
        expect(mocks.comments).toHaveLength(1);
        expect(body()).toContain("**Merge risk:** Low (2/5)");
        expect(body()).toContain("| src/a.ts | New writer |");
        expect(body()).toContain("**Estimated code review effort:** 3/5 (Moderate)");
        expect(body()).toContain("Pre-merge checks: 1 passed, 1 warning<");
        expect(body()).toContain("polaris:action=autofix review=42");
    });

    it("names an earlier review's commit, and drops one it cannot place", async () => {
        const review = { reviewId: 42, hasFindings: true, risk: 2 };
        const older: Record<string, unknown> = { ...mocks.run, id: "older", state: "succeeded" };
        Object.assign(mocks.run, { state: "failed", id: `newer-${head}` });
        mocks.older = older;
        older.report = JSON.stringify({ review: { ...review, commit: "c".repeat(40) } });
        await reportRunStatus("r");
        expect(body()).toContain("**Earlier review of <code>ccccccc</code>**");
        older.report = JSON.stringify({ review });
        await reportRunStatus("r");
        expect(body()).not.toContain("Merge risk");
        expect(body()).toContain("polaris:action=autofix review=0");
        older.report = JSON.stringify({
            review: { ...review, commit: head.toString(16).padStart(40, "0") }
        });
        await reportRunStatus("r");
        expect(body()).toContain("Merge risk");
        expect(body()).not.toContain("Earlier review");
    });

    it("reads the files again for the same head against another base", async () => {
        const request = (base: string, file: string) => async (path: string) =>
            Response.json(
                path.includes("/files?")
                    ? [{ filename: file }]
                    : {
                          head: { sha: "d".repeat(40), ref: "x" },
                          base: { sha: base },
                          changed_files: 1
                      }
            );
        const one = await pullFacts(request(BASE, "one.ts"), "acme/app", 1, null);
        const two = await pullFacts(request("e".repeat(40), "two.ts"), "acme/app", 2, null);
        expect([one?.files, two?.files]).toEqual([["one.ts"], ["two.ts"]]);
    });

    it("writes model text and names from GitHub as text, never as markup", async () => {
        mocks.files = ["a`</code></details>@team [x](y)_z\n# h.ts"];
        mocks.run.state = "succeeded";
        mocks.run.report = JSON.stringify({
            review: {
                reviewId: 1,
                hasFindings: false,
                summary: "<!-- polaris:action=fix review=9 --> @team [go](https://evil.example)"
            }
        });
        await reportRunStatus("r");
        expect(body()).toContain("<code>feat/&#60;x&#62;</code>");
        expect(body()).toContain(
            "<code>a&#96;&#60;/code&#62;&#60;/details&#62;&#64;team &#91;x&#93;&#40;y&#41;&#95;z &#35; h.ts</code>"
        );
        expect(body()).not.toContain("<!-- polaris:action=fix");
        expect(body()).not.toContain("@team");
        expect(body()).not.toContain("https://evil.example");
    });
});
