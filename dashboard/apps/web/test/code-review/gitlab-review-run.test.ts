/**
 * A GitLab review that was interrupted or overtaken: it neither stays running
 * for ever nor keeps its head from being reviewed.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    calls: [] as Array<[string, unknown]>,
    newer: null as { id: string } | null,
    note: vi.fn(async () => undefined),
    answer: "Looks wrong on line 3."
}));

vi.mock("@polaris/db", () => ({
    Prisma: { PrismaClientKnownRequestError: class extends Error {} },
    prisma: {
        gitlabReviewRepo: {
            findMany: async () => [
                {
                    id: "repo",
                    ownerId: "owner",
                    isPrivate: true,
                    pullRequests: true,
                    hookTokenHash: (await import("node:crypto"))
                        .createHash("sha256")
                        .update("secret")
                        .digest("hex")
                }
            ]
        },
        gitlabReviewRun: {
            updateMany: async (args: unknown) => mocks.calls.push(["updateMany", args]),
            deleteMany: async (args: unknown) => mocks.calls.push(["deleteMany", args]),
            create: async () => ({ id: "run-1" }),
            findFirst: async () => mocks.newer,
            update: async (args: unknown) => mocks.calls.push(["update", args])
        }
    }
}));
vi.mock("@/lib/domain-service", () => ({ publicAppUrl: async () => null }));
vi.mock("@/lib/agents/agent-defaults-service", () => ({
    ownReviewDefaults: async () => ({
        pullRequests: true,
        review: null,
        platform: { publicRepos: true, privateRepos: true, pullRequests: true, review: null }
    })
}));
vi.mock("@/lib/code-review/gitlab-api", () => ({
    gitlabTokenForUser: async () => "token",
    gitlabMergeRequestChanges: async () => ({ changes: [], truncated: false }),
    postGitlabNote: mocks.note,
    gitlabCompare: async () => null,
    addGitlabHook: vi.fn(),
    readGitlabProject: vi.fn(),
    removeGitlabHook: vi.fn()
}));
vi.mock("@/lib/automations/nodes/polar-model", () => ({
    polarAsker: async () => ({ ask: async () => ({ text: mocks.answer }) })
}));

import { handleGitlabWebhook } from "@/lib/code-review/gitlab-review";

const deliver = () =>
    handleGitlabWebhook({
        secret: "secret",
        payload: {
            object_kind: "merge_request",
            project: { id: 5 },
            object_attributes: { iid: 3, action: "open", title: "Cart", last_commit: { id: "abc" } }
        }
    });

const states = () =>
    mocks.calls
        .filter(([name]) => name === "update")
        .map(([, args]) => (args as { data: { state: string } }).data.state);

beforeEach(() => {
    mocks.calls.length = 0;
    mocks.newer = null;
    mocks.answer = "Looks wrong on line 3.";
    mocks.note.mockClear();
});

describe("a GitLab review", () => {
    it("closes interrupted runs and clears a failed one of the same head", async () => {
        expect(await deliver()).toEqual(["run-1"]);
        expect(mocks.calls.slice(0, 2).map(([name]) => name)).toEqual(["updateMany", "deleteMany"]);
        await vi.waitFor(() => expect(states()).toEqual(["succeeded"]));
    });

    it("posts nothing once a newer push is being reviewed", async () => {
        mocks.newer = { id: "run-2" };
        await deliver();
        await vi.waitFor(() => expect(states()).toEqual(["skipped"]));
        expect(mocks.note).not.toHaveBeenCalled();
    });

    it("posts no empty note", async () => {
        mocks.answer = "  ";
        await deliver();
        await vi.waitFor(() => expect(states()).toEqual(["failed"]));
        expect(mocks.note).not.toHaveBeenCalled();
    });
});
