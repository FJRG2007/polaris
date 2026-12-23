/**
 * Which of a webhook's automations open a steerable session rather than a run:
 * a rule's `target` decides, and a mention rule aimed at a session takes the
 * mention away from the run it would otherwise start.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    dispatchRun: vi.fn(),
    startIssueSession: vi.fn(),
    agentRepoByFullName: vi.fn(),
    earlierRun: vi.fn()
}));

vi.mock("@polaris/db", () => ({ prisma: { agentRun: { findFirst: mocks.earlierRun } } }));
// No automation listens here, so the rules answer every event as before.
vi.mock("@/lib/automations/code-events", () => ({ announceRepoEvent: async () => false }));
vi.mock("@/lib/agents/agent-run-service", () => ({
    finishAgentRun: vi.fn(),
    sweepStaleRuns: vi.fn(async () => 0),
    closeDeadServerRuns: vi.fn(async () => 0)
}));
vi.mock("@/lib/agents/agent-dispatch", () => ({ dispatchRun: mocks.dispatchRun }));
vi.mock("@/lib/agents/agent-fallback", () => ({ considerFallback: vi.fn(async () => undefined) }));
vi.mock("@/lib/github-service", () => ({ githubAppInstallationToken: vi.fn() }));
vi.mock("@/lib/agents/agent-defaults-service", () => ({
    policyForRepo: vi.fn(async () => ({
        privateRepos: true,
        publicRepos: true,
        issues: true,
        pullRequests: true
    }))
}));
vi.mock("@/lib/agents/agent-repo-service", () => ({
    agentRepoByFullName: mocks.agentRepoByFullName
}));
vi.mock("@/lib/agents/issue-sessions", () => ({ startIssueSession: mocks.startIssueSession }));
vi.mock("@/lib/agents/review-gate", async () => {
    const core = await import("@polaris/core");
    return {
        reviewSettingsFor: async () => core.DEFAULT_REVIEW,
        reviewedPushes: async () => 0,
        mentionsThisHour: async () => 0
    };
});

import { ALWAYS_ON_TRIGGER } from "@polaris/core";
import { githubAppInstallationToken } from "@/lib/github-service";
import { handleAgentWebhook } from "@/lib/agents/agent-webhook";

function rule(trigger: string, target: string, instructions = "") {
    return { trigger, target, instructions, condition: "{}", mode: null, enabled: true };
}

function repoWith(automations: ReturnType<typeof rule>[]) {
    return { id: "repo-1", ownerId: "owner-1", isPrivate: true, repoFullName: "acme/app", automations };
}

function issueOpened(body = "It crashes") {
    return handleAgentWebhook({
        event: "issues",
        appHandle: "polaris",
        payload: {
            action: "opened",
            repository: { full_name: "acme/app" },
            sender: { login: "dana", type: "User" },
            issue: { number: 12, title: "Crash on save", body, labels: [] }
        }
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    mocks.dispatchRun.mockResolvedValue({ runId: "run-1" });
    mocks.earlierRun.mockResolvedValue(null);
    mocks.startIssueSession.mockResolvedValue("session-1");
});

describe("automation target", () => {
    it("opens a session on the issue for a rule aimed at one", async () => {
        mocks.agentRepoByFullName.mockResolvedValue(
            repoWith([rule("issue.opened", "session", "Fix it")])
        );
        expect(await issueOpened()).toEqual(["session-1"]);
        expect(mocks.dispatchRun).not.toHaveBeenCalled();
        expect(mocks.startIssueSession).toHaveBeenCalledWith(
            expect.objectContaining({ issueNumber: 12, title: "Crash on save", instructions: "Fix it" })
        );
    });

    it("starts a run for a rule aimed at a run, next to a session for another", async () => {
        mocks.agentRepoByFullName.mockResolvedValue(
            repoWith([rule("issue.opened", "run"), rule("issue.opened", "session")])
        );
        expect(await issueOpened()).toEqual(["run-1", "session-1"]);
    });

    it("answers a mention with a session when a mention rule asks for one", async () => {
        mocks.agentRepoByFullName.mockResolvedValue(
            repoWith([rule(ALWAYS_ON_TRIGGER, "session", "Look at it")])
        );
        expect(await issueOpened("@polaris please look")).toEqual(["session-1"]);
        expect(mocks.dispatchRun).not.toHaveBeenCalled();
    });

    it("lists nothing when the session could not start", async () => {
        mocks.agentRepoByFullName.mockResolvedValue(repoWith([rule("issue.opened", "session")]));
        mocks.startIssueSession.mockResolvedValue(null);
        expect(await issueOpened()).toEqual([]);
    });
});

describe("the review's action checkboxes", () => {
    const box = (mark: string) =>
        `<!-- polaris:actions -->\n- [${mark}] <!-- polaris:action=fix review=42 --> **Fix all findings**`;

    function edited(sender: { login: string; type: string }, before: string, after: string) {
        return handleAgentWebhook({
            event: "issue_comment",
            appHandle: "polaris",
            payload: {
                action: "edited",
                repository: { full_name: "acme/app" },
                sender,
                issue: { number: 7, pull_request: {} },
                comment: { body: after, user: { login: "polaris[bot]", type: "Bot" } },
                changes: { body: { from: before } }
            }
        });
    }

    function permission(value: string, head = "acme/app") {
        vi.mocked(githubAppInstallationToken).mockResolvedValue("token");
        vi.stubGlobal(
            "fetch",
            vi.fn(async (url: string) =>
                Response.json(
                    url.includes("/pulls/")
                        ? { head: { repo: { full_name: head } } }
                        : { permission: value }
                )
            )
        );
    }

    beforeEach(() => mocks.agentRepoByFullName.mockResolvedValue(repoWith([])));
    afterEach(() => vi.unstubAllGlobals());

    it("starts a run when somebody who can write ticks a box", async () => {
        permission("write");
        const started = await edited({ login: "dana", type: "User" }, box(" "), box("x"));
        expect(started).toEqual(["run-1"]);
        expect(mocks.dispatchRun).toHaveBeenCalledWith(
            expect.objectContaining({ mode: "AddressReviews", prNumber: 7 })
        );
    });

    it("starts nothing for somebody who cannot write", async () => {
        permission("read");
        expect(await edited({ login: "eve", type: "User" }, box(" "), box("x"))).toEqual([]);
        expect(mocks.dispatchRun).not.toHaveBeenCalled();
    });

    it("starts nothing for a pull request from a fork", async () => {
        permission("write", "eve/app");
        expect(await edited({ login: "dana", type: "User" }, box(" "), box("x"))).toEqual([]);
        expect(mocks.dispatchRun).not.toHaveBeenCalled();
    });

    it("starts one run for an edit delivered twice", async () => {
        permission("write");
        const twice = () => edited({ login: "dana", type: "User" }, box(" "), box("x"));
        await Promise.all([twice(), twice()]);
        mocks.earlierRun.mockResolvedValue({ id: "run-1" });
        await twice();
        expect(mocks.dispatchRun).toHaveBeenCalledTimes(1);
    });

    it("reads the boxes of the status comment", async () => {
        permission("write");
        const status = (mark: string) =>
            `<!-- polaris-run-status -->\n- [${mark}] <!-- polaris:action=tests-pr review=0 --> Open one`;
        await edited({ login: "dana", type: "User" }, status(" "), status("x"));
        expect(mocks.dispatchRun).toHaveBeenCalledWith(
            expect.objectContaining({ mode: "Build", prNumber: 7 })
        );
    });

    it("starts nothing when the app rewrites its own comment", async () => {
        permission("admin");
        await edited({ login: "polaris[bot]", type: "Bot" }, box(" "), box("x"));
        expect(mocks.dispatchRun).not.toHaveBeenCalled();
    });
});
