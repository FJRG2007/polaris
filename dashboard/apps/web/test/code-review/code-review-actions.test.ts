/**
 * The Code review page's actions: preferences are validated, an unchanged
 * save is never written, a save touches only the fields the page shows, and a
 * repository's switch lands where its host keeps it - the repository bot's row
 * on GitHub (adding it with the tiers' defaults when it is new), a project
 * webhook on GitLab.
 */

import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    own: { pullRequests: null as boolean | null, review: {} as Record<string, unknown> },
    platformPullRequests: null as boolean | null,
    agentRepo: null as Record<string, unknown> | null,
    polarUse: true
}));
const mocks = vi.hoisted(() => ({
    saveOwnReviewDefaults: vi.fn(),
    enableRepoAction: vi.fn(),
    setGitlabReview: vi.fn(),
    agentRepoUpdate: vi.fn(),
    setAgentRepoEnabled: vi.fn(),
    syncRepoWorkflow: vi.fn(),
    defaultConfigFor: vi.fn()
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({
    requirePermission: async () => ({ id: "user-1", isAdmin: false })
}));
vi.mock("@/lib/polar/shelf", () => ({ polarShelfOrg: async () => undefined }));
vi.mock("@/lib/polar/access", () => ({ polarAccessFor: async () => ({ use: state.polarUse }) }));
vi.mock("@polaris/db", () => ({
    prisma: {
        agentRepo: {
            findUnique: vi.fn(async () => state.agentRepo),
            update: mocks.agentRepoUpdate
        }
    }
}));
vi.mock("@/lib/agents/agent-defaults-service", () => ({
    ownReviewDefaults: async () => ({
        pullRequests: state.own.pullRequests,
        review: { ...core.INHERIT_REVIEW, ...state.own.review },
        platform: { pullRequests: state.platformPullRequests, review: core.INHERIT_REVIEW }
    }),
    saveOwnReviewDefaults: mocks.saveOwnReviewDefaults
}));
vi.mock("@/lib/agents/model-keys", () => ({ providersFor: async () => ["anthropic"] }));
vi.mock("@/lib/agents/model-default", () => ({ firstModelOf: () => "anthropic/fixture-model" }));
vi.mock("@/lib/agents/agent-workflow", () => ({ syncRepoWorkflow: mocks.syncRepoWorkflow }));
vi.mock("@/lib/agents/agent-repo-service", () => ({
    defaultConfigFor: mocks.defaultConfigFor,
    getAgentRepo: vi.fn(),
    setAgentRepoEnabled: mocks.setAgentRepoEnabled
}));
vi.mock("@/app/(app)/automations/code-review/actions", () => ({
    enableRepoAction: mocks.enableRepoAction
}));
vi.mock("@/lib/code-review/repo-listing", () => ({
    forgetGithubList: vi.fn(),
    listCodeReviewRepos: vi.fn()
}));
vi.mock("@/lib/code-review/gitlab-review", () => ({
    GitlabReviewError: class extends Error {},
    setGitlabReview: mocks.setGitlabReview
}));

import {
    saveCodeReviewPreferencesAction,
    setCodeReviewRepoAction
} from "@/app/(app)/polar/code-review/actions";

beforeEach(() => {
    vi.clearAllMocks();
    state.own = { pullRequests: null, review: {} };
    state.platformPullRequests = null;
    state.agentRepo = null;
    state.polarUse = true;
    mocks.enableRepoAction.mockResolvedValue({});
    mocks.syncRepoWorkflow.mockResolvedValue({});
    mocks.defaultConfigFor.mockResolvedValue({
        execution: "server",
        poolId: null,
        model: "anthropic/fixture-model",
        effort: "medium",
        push: "restricted",
        shell: "restricted",
        enabled: true,
        pullRequests: null,
        issues: null,
        gate: null,
        review: null,
        learnings: null,
        advice: { execution: "server" }
    });
});

describe("an account without Polar", () => {
    it("is refused by every action and nothing is written", async () => {
        state.polarUse = false;
        const saved = await saveCodeReviewPreferencesAction({ autoReview: true });
        const switched = await setCodeReviewRepoAction({ repoId: "repo-1", enabled: true });
        expect(saved).toHaveProperty("error");
        expect(switched).toHaveProperty("error");
        expect(mocks.saveOwnReviewDefaults).not.toHaveBeenCalled();
        expect(mocks.enableRepoAction).not.toHaveBeenCalled();
        expect(mocks.setAgentRepoEnabled).not.toHaveBeenCalled();
    });
});

describe("saving preferences", () => {
    it("refuses what the schema refuses", async () => {
        const answer = await saveCodeReviewPreferencesAction({
            autoReview: "yes",
            trigger: "open",
            exhaustive: false
        });
        expect(answer.error).toBeTruthy();
        expect(mocks.saveOwnReviewDefaults).not.toHaveBeenCalled();
    });

    it("skips a save that changes nothing", async () => {
        // Nothing stored: review on by the deployment's default, first-open trigger.
        const answer = await saveCodeReviewPreferencesAction({
            autoReview: true,
            trigger: "open",
            exhaustive: false
        });
        expect(answer).toEqual({ saved: { autoReview: true, trigger: "open", exhaustive: false } });
        expect(mocks.saveOwnReviewDefaults).not.toHaveBeenCalled();
    });

    it("writes only the page's fields, keeping the rest of the tier", async () => {
        state.own.review = { drafts: true, labels: ["review"] };
        await saveCodeReviewPreferencesAction({
            autoReview: true,
            trigger: "smart",
            exhaustive: true
        });
        expect(mocks.saveOwnReviewDefaults).toHaveBeenCalledWith("user-1", {
            // Still the deployment's answer, so still inherited.
            pullRequests: null,
            review: {
                ...core.INHERIT_REVIEW,
                drafts: true,
                labels: ["review"],
                incremental: true,
                pushMode: "smart",
                profile: "assertive"
            }
        });
    });

    it("stores a default that differs from the deployment's", async () => {
        await saveCodeReviewPreferencesAction({
            autoReview: false,
            trigger: "open",
            exhaustive: false
        });
        expect(mocks.saveOwnReviewDefaults).toHaveBeenCalledWith(
            "user-1",
            expect.objectContaining({ pullRequests: false })
        );
    });
});

describe("a repository's switch", () => {
    it("adds a new GitHub repository with its own review switch on", async () => {
        const answer = await setCodeReviewRepoAction({
            provider: "github",
            fullName: "acme/app",
            isPrivate: true,
            enabled: true
        });
        expect(answer).toEqual({ on: true });
        expect(mocks.enableRepoAction).toHaveBeenCalledWith(
            expect.objectContaining({
                repoFullName: "acme/app",
                installationId: "acme",
                config: expect.objectContaining({
                    pullRequests: true,
                    model: "anthropic/fixture-model"
                })
            })
        );
        expect(mocks.enableRepoAction.mock.calls[0]?.[0].config).not.toHaveProperty("advice");
    });

    it("connects on Automatic when no tier chose a model, even with no provider key yet", async () => {
        // The model asked of the tiers is the fallback: Automatic, never a provider's first model.
        mocks.defaultConfigFor.mockImplementation(
            async (_owner, _name, _private, fallback: string) => ({
                execution: "server",
                poolId: null,
                model: fallback,
                effort: "medium",
                push: "restricted",
                shell: "restricted",
                enabled: true,
                pullRequests: null,
                issues: null,
                gate: null,
                review: null,
                learnings: null,
                advice: { execution: "server" }
            })
        );
        const answer = await setCodeReviewRepoAction({
            provider: "github",
            fullName: "acme/app",
            isPrivate: false,
            enabled: true
        });
        expect(answer).toEqual({ on: true });
        expect(mocks.defaultConfigFor.mock.calls[0]?.[3]).toBe("auto");
        expect(mocks.enableRepoAction.mock.calls[0]?.[0].config.model).toBe("auto");
    });

    it("passes on why GitHub refused the repository", async () => {
        mocks.enableRepoAction.mockResolvedValue({
            error: "The GitHub App is not installed on acme."
        });
        expect(
            await setCodeReviewRepoAction({
                provider: "github",
                fullName: "acme/app",
                isPrivate: true,
                enabled: true
            })
        ).toEqual({ error: "The GitHub App is not installed on acme." });
    });

    it("does nothing to turn off a repository the bot is not on", async () => {
        expect(
            await setCodeReviewRepoAction({
                provider: "github",
                fullName: "acme/app",
                isPrivate: true,
                enabled: false
            })
        ).toEqual({ on: false });
        expect(mocks.enableRepoAction).not.toHaveBeenCalled();
        expect(mocks.agentRepoUpdate).not.toHaveBeenCalled();
    });

    it("sets an existing repository's own switch, and switches the bot back on with review", async () => {
        state.agentRepo = {
            id: "11111111-1111-4111-8111-111111111111",
            enabled: false,
            pullRequests: null,
            execution: "actions",
            poolId: null,
            repoFullName: "acme/app"
        };
        await setCodeReviewRepoAction({
            provider: "github",
            fullName: "acme/app",
            isPrivate: true,
            enabled: true
        });
        expect(mocks.agentRepoUpdate).toHaveBeenCalledWith({
            where: { id: "11111111-1111-4111-8111-111111111111" },
            data: { pullRequests: true }
        });
        expect(mocks.setAgentRepoEnabled).toHaveBeenCalledWith(
            "user-1",
            "11111111-1111-4111-8111-111111111111",
            true,
            undefined
        );
        expect(mocks.syncRepoWorkflow).toHaveBeenCalledWith(
            expect.objectContaining({ enabled: true })
        );
    });

    it("switches a GitLab project through its webhook, and needs its id", async () => {
        const toggle = {
            provider: "gitlab",
            fullName: "group/sub/app",
            isPrivate: true,
            enabled: true
        };
        expect((await setCodeReviewRepoAction(toggle)).error).toBeTruthy();
        expect(await setCodeReviewRepoAction({ ...toggle, projectId: 42 })).toEqual({ on: true });
        expect(mocks.setGitlabReview).toHaveBeenCalledWith("user-1", {
            projectId: 42,
            enabled: true
        });
    });
});
