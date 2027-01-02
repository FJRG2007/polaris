import { beforeEach, describe, expect, it, vi } from "vitest";

const dispatch = vi.fn(async (_input: unknown) => ({ runId: "run1" }));
const found = vi.fn();
const resolved = vi.fn();
const reviewed = vi.fn();

vi.mock("@polaris/db", () => ({ prisma: { agentRun: { count: (query: unknown) => reviewed(query) } } }));
vi.mock("@/lib/agents/agent-dispatch", () => ({ dispatchRun: dispatch }));
vi.mock("@/lib/agents/agent-fallback", () => ({ considerFallback: vi.fn() }));
vi.mock("@/lib/github-service", () => ({ githubAppInstallationToken: async () => null }));
vi.mock("@/lib/agents/agent-defaults-service", () => ({ policyForRepo: async () => ({}) }));
vi.mock("@/lib/agents/agent-repo-service", () => ({ agentRepoByFullName: found }));
vi.mock("@/lib/code-review/webhook-seen", () => ({ recordWebhookSeen: vi.fn() }));
vi.mock("@/lib/agents/session-pull-notices", () => ({ noticePullEvent: vi.fn() }));
vi.mock("@/lib/agents/review-gate", () => ({
    mentionsThisHour: async () => 0,
    pushedFiles: async () => null,
    reviewedPushes: async () => 0,
    reviewSettingsFor: resolved
}));
vi.mock("@/lib/agents/issue-sessions", () => ({ startIssueSession: vi.fn() }));
vi.mock("@/lib/agents/agent-run-service", () => ({
    closeDeadServerRuns: async () => 0,
    finishAgentRun: vi.fn(),
    sweepStaleRuns: async () => 0
}));
vi.mock("@/lib/automations/code-events", () => ({ announceRepoEvent: async () => false }));
vi.mock("@polaris/core", async (original) => ({
    ...(await original<typeof import("@polaris/core")>()),
    policyAllowsVisibility: () => true,
    policyAllowsTrigger: () => true,
    reviewSkip: () => null
}));

const { handleAgentWebhook } = await import("./agent-webhook");

const opened = () =>
    handleAgentWebhook({
        event: "pull_request",
        appHandle: "polaris-bot",
        payload: {
            action: "opened",
            repository: { full_name: "acme/api", default_branch: "main" },
            sender: { login: "octocat", type: "User" },
            pull_request: {
                number: 7,
                title: "Change",
                head: { sha: "abc1234", ref: "topic", repo: { full_name: "acme/api" } },
                base: { ref: "main" },
                user: { login: "octocat" }
            }
        }
    });

const repo = (skippedPrs: number[]) => ({
    id: "r1",
    ownerId: "o1",
    repoFullName: "acme/api",
    review: null,
    isPrivate: true,
    skippedPrs,
    automations: [{ trigger: "pr.opened", condition: "{}", mode: "Review", target: "run", instructions: "" }]
});

beforeEach(() => {
    vi.clearAllMocks();
    reviewed.mockResolvedValue(0);
    resolved.mockResolvedValue({ incremental: true, drafts: false, pauseAfter: 0 });
});

describe("a paused pull request", () => {
    it("starts no automatic review", async () => {
        found.mockResolvedValue(repo([7]));
        expect(await opened()).toEqual([]);
        expect(dispatch).not.toHaveBeenCalled();
    });

    it("leaves the others reviewed, with the head commit on the run", async () => {
        found.mockResolvedValue(repo([8]));
        expect(await opened()).toEqual(["run1"]);
        expect(dispatch).toHaveBeenCalledWith(
            expect.objectContaining({ prNumber: 7, headSha: "abc1234" })
        );
    });

    it("is not reviewed twice on one commit", async () => {
        found.mockResolvedValue(repo([]));
        reviewed.mockResolvedValue(1);
        expect(await opened()).toEqual([]);
        expect(dispatch).not.toHaveBeenCalled();
    });
});
