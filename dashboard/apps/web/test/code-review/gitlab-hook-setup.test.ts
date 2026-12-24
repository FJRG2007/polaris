/**
 * Turning review on for a GitLab project: the webhook is only handed an address
 * GitLab can reach, and a refused hook leaves a reason the page can word.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    publicUrl: "https://polaris.example.test" as string | null,
    upserts: 0,
    updates: [] as Array<Record<string, unknown>>,
    hooks: [] as Array<{ url: string }>,
    hookFails: false
}));

vi.mock("@polaris/db", () => ({
    Prisma: {},
    prisma: {
        gitlabReviewRepo: {
            upsert: vi.fn(async () => {
                state.upserts += 1;
                return { id: "row-1", hookId: null };
            }),
            update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
                state.updates.push(data);
                return {};
            })
        }
    }
}));
vi.mock("@/lib/domain-service", () => ({ publicAppUrl: async () => state.publicUrl }));
vi.mock("@/lib/agents/agent-defaults-service", () => ({ ownReviewDefaults: async () => ({}) }));
vi.mock("@/lib/code-review/gitlab-api", () => ({
    gitlabTokenForUser: async () => "glpat-fixture",
    readGitlabProject: async () => ({ id: 7, fullName: "acme/app", private: true }),
    addGitlabHook: async (_token: string, _id: number, hook: { url: string }) => {
        if (state.hookFails) throw new Error("403 Forbidden from gitlab.example");
        state.hooks.push(hook);
        return 99;
    },
    removeGitlabHook: async () => undefined,
    gitlabCompare: async () => null,
    gitlabMergeRequestChanges: async () => null,
    postGitlabNote: async () => undefined
}));

import { GitlabReviewError, setGitlabReview } from "@/lib/code-review/gitlab-review";

beforeEach(() => {
    state.publicUrl = "https://polaris.example.test";
    state.upserts = 0;
    state.updates = [];
    state.hooks = [];
    state.hookFails = false;
});

describe("adding a GitLab project's webhook", () => {
    it("hands GitLab the public address", async () => {
        await setGitlabReview("user-1", { projectId: 7, enabled: true });
        expect(state.hooks).toEqual([
            expect.objectContaining({
                url: "https://polaris.example.test/api/code-review/gitlab/webhook"
            })
        ]);
    });

    it("refuses before saving anything when this instance has no public address", async () => {
        state.publicUrl = null;
        await expect(
            setGitlabReview("user-1", { projectId: 7, enabled: true })
        ).rejects.toBeInstanceOf(GitlabReviewError);
        expect(state.upserts).toBe(0);
        expect(state.hooks).toEqual([]);
    });

    it("stores a reason key, never GitLab's own message", async () => {
        state.hookFails = true;
        await expect(
            setGitlabReview("user-1", { projectId: 7, enabled: true })
        ).rejects.toMatchObject({
            reason: "hookFailed"
        });
        expect(state.updates).toEqual([{ error: "hookFailed" }]);
    });
});
