/**
 * The webhook starts an automatic review only for the pull requests the review
 * settings let through: drafts wait to be made ready, new pushes are reviewed
 * only when that is on and stop after the pause, and asking for a review by
 * name is never filtered.
 */

import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    dispatchRun: vi.fn(),
    agentRepoByFullName: vi.fn(),
    reviewSettingsFor: vi.fn(),
    reviewedPushes: vi.fn(),
    mentionsThisHour: vi.fn(),
    pushedFiles: vi.fn(),
    pullRequests: true
}));

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/automations/code-events", () => ({ announceRepoEvent: async () => false }));
vi.mock("@/lib/agents/agent-run-service", () => ({
    finishAgentRun: vi.fn(),
    sweepStaleRuns: vi.fn(async () => 0),
    closeDeadServerRuns: vi.fn(async () => 0)
}));
vi.mock("@/lib/agents/agent-dispatch", () => ({ dispatchRun: mocks.dispatchRun }));
vi.mock("@/lib/agents/agent-fallback", () => ({ considerFallback: vi.fn(async () => undefined) }));
vi.mock("@/lib/github-service", () => ({
    githubAppInstallationToken: vi.fn(async () => "token-1")
}));
vi.mock("@/lib/agents/agent-defaults-service", () => ({
    policyForRepo: vi.fn(async () => ({
        privateRepos: true,
        publicRepos: true,
        issues: true,
        pullRequests: mocks.pullRequests
    }))
}));
vi.mock("@/lib/agents/agent-repo-service", () => ({
    agentRepoByFullName: mocks.agentRepoByFullName
}));
vi.mock("@/lib/agents/issue-sessions", () => ({ startIssueSession: vi.fn() }));
vi.mock("@/lib/agents/review-gate", () => ({
    reviewSettingsFor: mocks.reviewSettingsFor,
    reviewedPushes: mocks.reviewedPushes,
    mentionsThisHour: mocks.mentionsThisHour,
    pushedFiles: mocks.pushedFiles
}));

import { handleAgentWebhook } from "@/lib/agents/agent-webhook";

const rule = (trigger: string) => ({
    trigger,
    target: "run",
    instructions: "",
    condition: "{}",
    mode: null,
    enabled: true
});

function prEvent(
    action: string,
    pr: Record<string, unknown> = {},
    extra: Record<string, unknown> = {}
) {
    return handleAgentWebhook({
        event: "pull_request",
        appHandle: "polaris",
        payload: {
            action,
            repository: { full_name: "acme/app", default_branch: "main" },
            sender: { login: "dana", type: "User" },
            pull_request: {
                number: 7,
                title: "Add the export button",
                body: "",
                draft: false,
                user: { login: "dana" },
                base: { ref: "main" },
                head: { repo: { full_name: "acme/app" }, sha: "abc123" },
                labels: [],
                ...pr
            },
            ...extra
        }
    });
}

const fetchMock = vi.fn();

function commentEvent(body: string, extra: Record<string, unknown> = {}, isPrivate = true) {
    mocks.agentRepoByFullName.mockResolvedValue({
        id: "repo-1",
        ownerId: "owner-1",
        isPrivate,
        repoFullName: "acme/app",
        review: null,
        automations: []
    });
    return handleAgentWebhook({
        event: "pull_request_review_comment",
        appHandle: "polaris",
        payload: {
            action: "created",
            repository: { full_name: "acme/app", default_branch: "main" },
            sender: { login: "eve", type: "User" },
            comment: { body, ...extra },
            pull_request: {
                number: 7,
                title: "x",
                user: { login: "dana" },
                base: { ref: "main" },
                head: { repo: { full_name: "acme/app" }, sha: "abc123" },
                labels: []
            }
        }
    });
}

const settings = (over: Partial<core.ResolvedReview> = {}) => ({ ...core.DEFAULT_REVIEW, ...over });

beforeEach(() => {
    vi.clearAllMocks();
    mocks.pullRequests = true;
    mocks.dispatchRun.mockResolvedValue({ runId: "run-1" });
    mocks.reviewedPushes.mockResolvedValue(0);
    mocks.mentionsThisHour.mockResolvedValue(0);
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    mocks.reviewSettingsFor.mockResolvedValue(settings());
    mocks.agentRepoByFullName.mockResolvedValue({
        id: "repo-1",
        ownerId: "owner-1",
        isPrivate: true,
        repoFullName: "acme/app",
        review: null,
        automations: [rule("pr.opened"), rule("pr.updated"), rule("pr.review_requested")]
    });
});

describe("automatic reviews", () => {
    it("reviews a pull request that passes the filters", async () => {
        expect(await prEvent("opened")).toEqual(["run-1"]);
        expect(mocks.reviewSettingsFor).toHaveBeenCalledWith(
            expect.objectContaining({ id: "repo-1" }),
            { defaultBranch: "main", head: "abc123" }
        );
    });

    it("leaves a draft alone, then reviews it once it is ready", async () => {
        expect(await prEvent("opened", { draft: true })).toEqual([]);
        expect(await prEvent("ready_for_review")).toEqual(["run-1"]);
    });

    it("does not review a draft twice when drafts are reviewed", async () => {
        mocks.reviewSettingsFor.mockResolvedValue(settings({ drafts: true }));
        expect(await prEvent("opened", { draft: true })).toEqual(["run-1"]);
        expect(await prEvent("ready_for_review")).toEqual([]);
    });

    it("skips an ignored author", async () => {
        mocks.reviewSettingsFor.mockResolvedValue(settings({ ignoreAuthors: ["dana"] }));
        expect(await prEvent("opened")).toEqual([]);
    });

    it("reviews new pushes only when that is on, and pauses after the limit", async () => {
        expect(await prEvent("synchronize")).toEqual([]);
        mocks.reviewSettingsFor.mockResolvedValue(settings({ incremental: true, pauseAfter: 2 }));
        expect(await prEvent("synchronize")).toEqual(["run-1"]);
        expect(mocks.dispatchRun).toHaveBeenLastCalledWith(
            expect.objectContaining({ trigger: "pr.updated" })
        );
        mocks.reviewedPushes.mockResolvedValue(2);
        expect(await prEvent("synchronize")).toEqual([]);
    });

    it("reviews a push under Smart detect only when it changed enough", async () => {
        mocks.reviewSettingsFor.mockResolvedValue(
            settings({ incremental: true, pushMode: "smart" })
        );
        const push = { before: "1111111", after: "2222222" };
        mocks.pushedFiles.mockResolvedValue({
            files: [{ path: "README.md", additions: 40, deletions: 0, status: "modified" }],
            truncated: false
        });
        expect(await prEvent("synchronize", {}, push)).toEqual([]);
        expect(mocks.pushedFiles).toHaveBeenCalledWith("acme/app", "1111111", "2222222");
        mocks.pushedFiles.mockResolvedValue({
            files: [{ path: "src/lib/auth.ts", additions: 1, deletions: 1, status: "modified" }],
            truncated: false
        });
        expect(await prEvent("synchronize", {}, push)).toEqual(["run-1"]);
        // GitHub not saying what changed is a review, not a skip.
        mocks.pushedFiles.mockResolvedValue(null);
        expect(await prEvent("synchronize", {}, push)).toEqual(["run-1"]);
    });

    it("never asks what a push changed when every push is reviewed", async () => {
        mocks.reviewSettingsFor.mockResolvedValue(settings({ incremental: true, pushMode: "all" }));
        expect(await prEvent("synchronize", {}, { before: "1111111", after: "2222222" })).toEqual([
            "run-1"
        ]);
        expect(mocks.pushedFiles).not.toHaveBeenCalled();
    });

    it("follows up on a merge, never on a pull request closed unmerged", async () => {
        mocks.agentRepoByFullName.mockResolvedValue({
            id: "repo-1",
            ownerId: "owner-1",
            isPrivate: true,
            repoFullName: "acme/app",
            review: null,
            automations: [rule("pr.merged")]
        });
        expect(await prEvent("closed", { merged: false })).toEqual([]);
        expect(await prEvent("closed", { merged: true })).toEqual(["run-1"]);
        expect(mocks.dispatchRun).toHaveBeenLastCalledWith(
            expect.objectContaining({ trigger: "pr.merged" })
        );
    });

    it("never filters a review somebody asked for", async () => {
        mocks.reviewSettingsFor.mockResolvedValue(settings({ ignoreAuthors: ["dana"] }));
        expect(await prEvent("review_requested", { draft: true })).toEqual(["run-1"]);
        expect(mocks.reviewSettingsFor).not.toHaveBeenCalled();
    });
});

describe("the switch, not a rule", () => {
    const withRules = (...automations: Record<string, unknown>[]) =>
        mocks.agentRepoByFullName.mockResolvedValue({
            id: "repo-1",
            ownerId: "owner-1",
            isPrivate: true,
            repoFullName: "acme/app",
            review: null,
            automations
        });
    const reviewRule = { ...rule("pr.opened"), mode: "Review" };

    // Also what a repository whose rule was moved to an automation that is gone
    // looks like: `agentRepoByFullName` hands no moved rule over.
    it("reviews with no rule at all, once", async () => {
        withRules();
        expect(await prEvent("opened")).toEqual(["run-1"]);
        expect(mocks.dispatchRun).toHaveBeenCalledTimes(1);
        expect(mocks.dispatchRun).toHaveBeenCalledWith(
            expect.objectContaining({
                trigger: "pr.opened",
                mode: "Review",
                prNumber: 7,
                title: "Add the export button"
            })
        );
    });

    it("starts nothing with the switch off, whatever rules are left", async () => {
        mocks.pullRequests = false;
        withRules(reviewRule);
        expect(await prEvent("opened")).toEqual([]);
        expect(mocks.dispatchRun).not.toHaveBeenCalled();
    });

    it("starts one review where an old review rule is still there", async () => {
        withRules(reviewRule, rule("pr.opened"));
        expect(await prEvent("opened")).toEqual(["run-1"]);
        expect(mocks.dispatchRun).toHaveBeenCalledTimes(1);
    });

    it("keeps the rules that ask for something else, beside the review", async () => {
        withRules(
            { ...rule("pr.opened"), mode: "Plan" },
            { ...rule("pr.opened"), instructions: "Update the changelog." }
        );
        expect(await prEvent("opened")).toHaveLength(3);
        expect(mocks.dispatchRun.mock.calls.map(([input]) => input.mode)).toEqual([
            "Review",
            "Plan",
            null
        ]);
    });
});

describe("who is answered", () => {
    it("answers a mention, and not one from an ignored login", async () => {
        expect(await commentEvent("@polaris look")).toEqual(["run-1"]);
        mocks.reviewSettingsFor.mockResolvedValue(settings({ ignoreMentionsFrom: ["EVE"] }));
        expect(await commentEvent("@polaris look")).toEqual([]);
    });

    it("asks GitHub on a public repository unless strangers are allowed", async () => {
        fetchMock.mockResolvedValue(new Response(JSON.stringify({ permission: "read" })));
        expect(await commentEvent("@polaris look", {}, false)).toEqual([]);
        mocks.reviewSettingsFor.mockResolvedValue(settings({ mentionsFromAnyone: true }));
        fetchMock.mockClear();
        expect(await commentEvent("@polaris look", {}, false)).toEqual(["run-1"]);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("stops at the hourly limit", async () => {
        mocks.reviewSettingsFor.mockResolvedValue(settings({ mentionsPerHour: 3 }));
        mocks.mentionsThisHour.mockResolvedValue(3);
        expect(await commentEvent("@polaris look")).toEqual([]);
    });

    it("answers a reply in its own thread only when replies are on", async () => {
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ user: { login: "polaris[bot]", type: "Bot" } }))
        );
        expect(await commentEvent("why?", { in_reply_to_id: 55 })).toEqual([]);
        mocks.reviewSettingsFor.mockResolvedValue(settings({ autoReply: true }));
        expect(await commentEvent("why?", { in_reply_to_id: 55 })).toEqual(["run-1"]);
        expect(String(fetchMock.mock.calls.at(-1)?.[0])).toContain("/pulls/comments/55");
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ user: { login: "dana", type: "User" } }))
        );
        expect(await commentEvent("why?", { in_reply_to_id: 56 })).toEqual([]);
    });
});
