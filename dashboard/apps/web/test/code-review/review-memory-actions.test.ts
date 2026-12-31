/**
 * The review memory's actions: nothing is read or written for a repository that
 * is not this person's, and a person looking as somebody else changes nothing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    viewingAs: false,
    owns: false,
    read: vi.fn(),
    save: vi.fn(async () => true)
}));

vi.mock("@/lib/session", () => ({
    requirePermission: async () => ({ id: "u", isAdmin: false, viewingAs: state.viewingAs })
}));
vi.mock("@polaris/db", () => ({
    prisma: { gitlabReviewRepo: { findFirst: async () => null } }
}));
vi.mock("@/app/(app)/polar/code-review/access", () => ({ codeReviewRefusal: async () => null }));
vi.mock("@/lib/polar/shelf", () => ({ polarShelfOrg: async () => null }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/agents/agent-repo-service", () => ({
    getAgentRepo: async () => (state.owns ? { repoFullName: "a/b" } : null)
}));
vi.mock("@/lib/code-review/review-memory", () => ({
    REASON_MAX: 500,
    GUIDANCE_MAX: 800,
    MEMORY_PAGE: 20,
    githubRepoKey: (name: string) => `github:${name}`,
    gitlabRepoKey: (id: number) => `gitlab:${id}`,
    readReviewMemory: state.read,
    saveGuidance: state.save
}));

import * as actions from "@/app/(app)/polar/code-review/review-memory-actions";

const REPO = "0199a1b2-0000-7000-8000-000000000001";

beforeEach(() => {
    state.viewingAs = false;
    state.owns = false;
    state.read.mockReset();
    state.save.mockClear();
});

describe("review memory actions", () => {
    it("reads nothing for a repository that is not theirs", async () => {
        for (const target of [{ repoId: REPO }, { projectId: 7 }]) {
            expect(await actions.readReviewMemoryAction({ target })).toHaveProperty("error");
        }
        expect(state.read).not.toHaveBeenCalled();
    });

    it("saves guidance for the signed-in owner only, and never while viewing as", async () => {
        const input = { kind: "save", id: REPO, text: "Keep it" };
        expect(await actions.changeReviewMemoryAction(input)).toEqual({});
        expect(state.save).toHaveBeenCalledWith("u", REPO, "Keep it");
        state.viewingAs = true;
        expect(await actions.changeReviewMemoryAction(input)).toHaveProperty("error");
        expect(state.save).toHaveBeenCalledTimes(1);
    });

    it("refuses a shape it does not know", async () => {
        expect(await actions.changeReviewMemoryAction({ kind: "save", id: "1" })).toHaveProperty(
            "error"
        );
        expect(state.save).not.toHaveBeenCalled();
    });
});
