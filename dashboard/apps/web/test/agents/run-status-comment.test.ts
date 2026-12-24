/**
 * The status comment a server review keeps on its pull request.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    run: {} as Record<string, unknown>,
    comments: [] as { id: number; body: string; user: { login: string; type: string } }[],
    status: 200,
    writes: [] as string[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentRun: {
            findUnique: async () => mocks.run,
            findFirst: async () => mocks.run
        }
    }
}));
vi.mock("@/lib/github-service", () => ({
    githubAppHandle: async () => "polaris-agi",
    githubAppInstallationToken: async () => "token"
}));

import { reportRunStatus, RUN_STATUS_COMMENT_MARK } from "@/lib/agents/run-status-comment";

beforeEach(() => {
    mocks.run = {
        execution: "server",
        prNumber: 7,
        repo: { repoFullName: "acme/app" },
        state: "queued",
        startedAt: null,
        error: null,
        failureKind: null
    };
    mocks.comments = [];
    mocks.status = 200;
    mocks.writes = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
        if (mocks.status !== 200) return new Response("{}", { status: mocks.status });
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
        expect(mocks.comments[0]?.body).toContain("The review failed.");
        expect(mocks.comments[0]?.body).toContain("rate limit");
        expect(mocks.comments[0]?.body).not.toContain("/workspace");
    });

    it("reuses a marked comment, also when two writes overlap", async () => {
        await Promise.all([reportRunStatus("r"), reportRunStatus("r")]);
        expect(mocks.writes).toEqual(["POST"]);
        mocks.run.state = "succeeded";
        await reportRunStatus("r");
        expect(mocks.comments).toHaveLength(1);
        expect(mocks.comments[0]?.body).toBe(
            `${RUN_STATUS_COMMENT_MARK}\n**Polaris review**\n\nReview posted.`
        );
    });

    it("does not throw when GitHub refuses", async () => {
        const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
        mocks.status = 500;
        await expect(reportRunStatus("r")).resolves.toBeUndefined();
        expect(logged).toHaveBeenCalled();
        logged.mockRestore();
    });
});
