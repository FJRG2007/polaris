import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    repos: vi.fn(),
    pulls: vi.fn()
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentRepo: { findMany: mocks.repos },
        gitlabReviewRepo: { findMany: async () => [] }
    }
}));
vi.mock("@/lib/polar/shelf", () => ({ polarScope: () => ({}) }));
vi.mock("@/lib/code-review/gitlab-review", () => ({ gitlabReviewOn: async () => false }));
vi.mock("@/lib/code-review/repo-listing", () => ({
    githubPullRequestsResolver: async () => (_name: string, set: boolean | null) => set ?? true
}));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/agents/agent-pause", () => ({ CREDIT_FAILURE_KINDS: ["provider-billing"] }));
vi.mock("@/lib/agents/repo-model-service", () => ({
    catalogFacts: async () => ({ names: { "openai/gpt-6.3-astra": "GPT-6.3 Astra" }, efforts: {} })
}));
vi.mock("@/lib/agents/chatgpt-plan-credential", () => ({
    planAccounts: async () => [{ id: "acc1", label: "ChatGPT-plan" }]
}));
vi.mock("@/lib/agents/plan-models", () => ({ chatgptPlanListing: async () => ({ models: [] }) }));
vi.mock("@/lib/polar/claude-subscription/accounts", () => ({ claudeAccounts: async () => [] }));

import { instanceModelSlug } from "@/lib/agents/repo-model";
import { connectedReposPage } from "@/lib/code-review/connected-repos";

const NETWORK =
    "the command failed (exit 1): failed to create network x_default: Error response from daemon: all predefined address pools have been fully subnetted";
const slug = instanceModelSlug("chatgpt-plan.acc1", "gpt-6.3-astra")!;

const repo = (run: Record<string, unknown> | null, over: Record<string, unknown> = {}) => ({
    id: "r1",
    repoFullName: "owner/repo",
    isPrivate: true,
    execution: "server",
    model: slug,
    enabled: true,
    pullRequests: null,
    error: NETWORK,
    runs: run ? [{ createdAt: new Date("2026-12-23T00:45:00Z"), error: null, failureKind: null, ...run }] : [],
    ...over
});

async function row(stored: ReturnType<typeof repo>) {
    mocks.repos.mockResolvedValue([stored]);
    const page = await connectedReposPage("u1", undefined, { query: "", cursor: null });
    return page.items[0]!;
}

describe("a connected repository's row", () => {
    beforeEach(() => mocks.repos.mockReset());

    it("shows the latest run's outcome, not an older stored error", async () => {
        const limited = await row(
            repo({ state: "failed", error: "ChatGPT plan limit reached, resets at 2026-12-23T05:00:00Z." })
        );
        expect(limited.error).toBe("text.runUsageLimit");
        expect((await row(repo({ state: "succeeded" }))).error).toBeNull();
    });

    it("never shows raw daemon text", async () => {
        expect((await row(repo({ state: "failed", error: NETWORK }))).error).toBe("text.runFailed");
        expect((await row(repo(null))).error).toBe("text.setupFailed");
    });

    it("names the model and its account, and keeps the stored id", async () => {
        expect((await row(repo(null))).model).toEqual({
            automatic: false,
            name: "GPT-6.3 Astra - ChatGPT-plan",
            id: slug
        });
    });

    it("says reviews are off only when the repository or its default says so", async () => {
        expect((await row(repo(null, { pullRequests: false }))).on).toBe(false);
        expect((await row(repo(null, { pullRequests: true }))).on).toBe(true);
        expect((await row(repo(null))).on).toBe(true);
    });
});
