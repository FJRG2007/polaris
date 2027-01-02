/**
 * Which of a webhook's automations open a steerable session rather than a run:
 * a rule's `target` decides, and a mention rule aimed at a session takes the
 * mention away from the run it would otherwise start.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    dispatchRun: vi.fn(),
    startIssueSession: vi.fn(),
    agentRepoByFullName: vi.fn()
}));

vi.mock("@polaris/db", () => ({ prisma: {} }));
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
import { actionBoxes } from "@/lib/agents/review-actions";

function rule(trigger: string, target: string, instructions = "") {
    return { trigger, target, instructions, condition: "{}", mode: null, enabled: true };
}

function repoWith(automations: ReturnType<typeof rule>[]) {
    return {
        id: "repo-1",
        ownerId: "owner-1",
        isPrivate: true,
        repoFullName: "acme/app",
        automations
    };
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
            expect.objectContaining({
                issueNumber: 12,
                title: "Crash on save",
                instructions: "Fix it"
            })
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

    it("keys an edit with no delivery id by the edit itself", async () => {
        permission("write");
        const twice = () => edited({ login: "dana", type: "User" }, box(" "), box("x"));
        await Promise.all([twice(), twice()]);
        const keys = mocks.dispatchRun.mock.calls.map(([input]) => input.dispatchKey);
        expect(keys).toHaveLength(2);
        expect(keys[0]).toBe(keys[1]);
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

describe("comments on a pull request's conversation", () => {
    function comment(event: Record<string, unknown>, delivery: string) {
        return handleAgentWebhook({
            event: "issue_comment",
            appHandle: "polaris",
            delivery,
            payload: {
                repository: { full_name: "acme/app" },
                issue: { number: 7, pull_request: {}, labels: [] },
                ...event
            }
        });
    }

    beforeEach(() => {
        mocks.agentRepoByFullName.mockResolvedValue(repoWith([]));
        vi.mocked(githubAppInstallationToken).mockResolvedValue("token");
        vi.stubGlobal("fetch", async (url: string) =>
            Response.json(
                url.includes("/collaborators/")
                    ? { permission: "write" }
                    : { head: { repo: { full_name: "acme/app" } } }
            )
        );
    });
    afterEach(() => vi.unstubAllGlobals());

    it("records the pull request of a mention", async () => {
        await comment(
            {
                action: "created",
                sender: { login: "dana", type: "User" },
                comment: { body: "@polaris look" }
            },
            "d0"
        );
        expect(mocks.dispatchRun).toHaveBeenCalledWith(expect.objectContaining({ prNumber: 7 }));
    });

    it("keys a ticked box by its delivery, not by what it asks", async () => {
        const boxes = actionBoxes({ reviewId: 1, running: null });
        const tick = (delivery: string) =>
            comment(
                {
                    action: "edited",
                    sender: { login: "dana", type: "User" },
                    changes: { body: { from: `<!-- polaris-run-status -->\n${boxes}` } },
                    comment: {
                        id: 3,
                        user: { login: "polaris[bot]", type: "Bot" },
                        body: `<!-- polaris-run-status -->\n${boxes.replace("- [ ]", "- [x]")}`
                    }
                },
                delivery
            );
        await tick("d1");
        await tick("d1");
        await tick("d2");
        const asked = mocks.dispatchRun.mock.calls.map(([input]) => input);
        expect(asked.map((input) => input.dispatchKey)).toEqual([
            "repo-1:d1:review",
            "repo-1:d1:review",
            "repo-1:d2:review"
        ]);
        expect(new Set(asked.map((input) => input.prompt)).size).toBe(1);
    });
});

describe("what counts as asking", () => {
    beforeEach(() => mocks.agentRepoByFullName.mockResolvedValue(repoWith([])));

    const comment = (
        action: string,
        body: string,
        extra: Record<string, unknown> = {},
        sender = { login: "dana", type: "User" }
    ) =>
        handleAgentWebhook({
            event: "issue_comment",
            appHandle: "polaris",
            payload: {
                action,
                repository: { full_name: "acme/app" },
                sender,
                issue: { number: 7, pull_request: {} },
                comment: { id: 1, body, user: sender },
                ...extra
            }
        });

    it("is a comment being written, not edited or deleted afterwards", async () => {
        await comment("deleted", "@polaris review");
        await comment("edited", "@polaris review please", {
            changes: { body: { from: "@polaris review" } }
        });
        expect(mocks.dispatchRun).not.toHaveBeenCalled();
        await comment("edited", "@polaris review", { changes: { body: { from: "review" } } });
        await comment("created", "@polaris review");
        expect(mocks.dispatchRun).toHaveBeenCalledTimes(2);
    });

    it("is not quoting somebody who asked", async () => {
        await comment("created", "> @polaris review\n\nI would not.");
        expect(mocks.dispatchRun).not.toHaveBeenCalled();
    });

    it("is not another bot replying in a review thread", async () => {
        await handleAgentWebhook({
            event: "pull_request_review_comment",
            appHandle: "polaris",
            payload: {
                action: "created",
                repository: { full_name: "acme/app" },
                sender: { login: "otherbot[bot]", type: "Bot" },
                pull_request: { number: 7, head: { repo: { full_name: "acme/app" } } },
                comment: { id: 2, body: "Thanks!", in_reply_to_id: 1 }
            }
        });
        expect(mocks.dispatchRun).not.toHaveBeenCalled();
    });
});
