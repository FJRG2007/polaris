/**
 * A push while the review of an earlier one is waiting or running: only the
 * newest commit is reviewed, and a commit is reviewed once.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    finish: vi.fn(),
    findMany: vi.fn(
        async (_args: unknown): Promise<object[]> => [{ id: "older", startedAt: null }]
    ),
    count: vi.fn(async (_args: unknown) => 0),
    stop: vi.fn(async (_id: string) => undefined),
    dispatch: vi.fn(async () => ({ runId: "newer" }))
}));

vi.mock("@polaris/db", () => ({
    prisma: { agentRun: { findMany: mocks.findMany, count: mocks.count } }
}));
vi.mock("@/lib/agents/agent-server-executor", () => ({ stopServerRun: mocks.stop }));
vi.mock("@/lib/automations/code-events", () => ({
    announceRepoEvent: async () => false,
    repoEvent: () => ({ name: "code.pull-request-opened", payload: { repoId: "repo-1" } })
}));
vi.mock("@/lib/code-review/review-words", () => ({ movedReviewWords: async () => [] }));
vi.mock("@/lib/agents/agent-run-service", () => ({
    finishAgentRun: mocks.finish,
    sweepStaleRuns: vi.fn(async () => 0),
    closeDeadServerRuns: vi.fn(async () => 0)
}));
vi.mock("@/lib/agents/agent-dispatch", () => ({ dispatchRun: mocks.dispatch }));
vi.mock("@/lib/agents/agent-fallback", () => ({ considerFallback: vi.fn(async () => undefined) }));
vi.mock("@/lib/github-service", () => ({ githubAppInstallationToken: async () => "token" }));
vi.mock("@/lib/agents/agent-defaults-service", () => ({
    policyForRepo: async () => ({
        privateRepos: true,
        publicRepos: true,
        issues: true,
        pullRequests: true
    })
}));
vi.mock("@/lib/agents/agent-repo-service", () => ({
    agentRepoByFullName: async () => ({
        id: "repo-1",
        ownerId: "owner",
        orgId: null,
        repoFullName: "acme/app",
        isPrivate: true,
        enabled: true,
        rules: [],
        automations: [],
        skippedPrs: []
    })
}));
vi.mock("@/lib/agents/issue-sessions", () => ({ startIssueSession: vi.fn() }));
vi.mock("@/lib/agents/review-gate", async () => {
    const core = await import("@polaris/core");
    return {
        reviewSettingsFor: async () => ({
            ...core.DEFAULT_REVIEW,
            enabled: true,
            incremental: true,
            pushMode: "every"
        }),
        reviewedPushes: async () => 0,
        mentionsThisHour: async () => 0,
        pushedFiles: async () => null
    };
});

import { handleAgentWebhook } from "@/lib/agents/agent-webhook";

beforeEach(() => vi.clearAllMocks());

const push = () => {
    return handleAgentWebhook({
        event: "pull_request",
        appHandle: "polaris",
        payload: {
            action: "synchronize",
            before: "a".repeat(40),
            after: "b".repeat(40),
            repository: { full_name: "acme/app" },
            sender: { login: "dana", type: "User" },
            pull_request: {
                number: 7,
                title: "Add the export button",
                draft: false,
                user: { login: "dana" },
                base: { ref: "main" },
                head: { sha: "b".repeat(40), repo: { full_name: "acme/app" } },
                labels: []
            }
        }
    });
};

describe("a newer push", () => {
    it("drops the queued review of the commit before it", async () => {
        await push();
        expect(mocks.finish).toHaveBeenCalledWith("older", {
            state: "cancelled",
            error: "Replaced by the review of a newer commit."
        });
        expect(mocks.stop).not.toHaveBeenCalled();
    });

    it("ends the review already running, container included", async () => {
        mocks.findMany.mockResolvedValueOnce([{ id: "older", startedAt: new Date() }]);
        await push();
        expect(mocks.stop).toHaveBeenCalledWith("older");
        expect(mocks.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    state: { in: ["queued", "running"] },
                    NOT: { headSha: "b".repeat(40) }
                })
            })
        );
    });

    it("lets the running one finish once two in a row were dropped", async () => {
        const dropped = { error: "Replaced by the review of a newer commit." };
        mocks.findMany.mockResolvedValueOnce([
            { id: "running", startedAt: new Date() },
            { id: "waiting", startedAt: null }
        ]);
        mocks.findMany.mockResolvedValueOnce([dropped, dropped]);
        await push();
        expect(mocks.stop).not.toHaveBeenCalled();
        expect(mocks.finish).toHaveBeenCalledTimes(1);
        expect(mocks.finish).toHaveBeenCalledWith("waiting", expect.anything());
    });

    it("does not review a commit it already has a review of", async () => {
        mocks.count.mockResolvedValueOnce(1);
        await push();
        expect(mocks.dispatch).not.toHaveBeenCalled();
    });
});
