/**
 * Doing a run again: the same work, only for its owner, only once it is over,
 * and even while automatic runs are paused, because somebody pressed for it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findFirst: vi.fn(), dispatchRun: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({
    requirePermission: async () => ({ id: "user-1", isAdmin: false })
}));
vi.mock("@/lib/polar/shelf", () => ({ polarShelfOrg: async () => undefined }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@polaris/db", () => ({ prisma: { agentRun: { findFirst: mocks.findFirst } } }));
vi.mock("@/lib/agents/agent-dispatch", () => ({ dispatchRun: mocks.dispatchRun }));

import { retryRunAction } from "@/app/(app)/polar/settings/code-review/agent-actions";

const ID = "0190c6a0-0000-7000-8000-000000000001";
const repo = { id: "repo-1", enabled: true };
const run = {
    id: ID,
    repo,
    state: "failed",
    trigger: "pr.opened",
    parentRunId: null as string | null,
    prompt: "Review pull request #7.",
    title: "Add the export button",
    mode: "Review",
    instructions: null,
    issueNumber: null,
    prNumber: 7
};

beforeEach(() => {
    vi.clearAllMocks();
    mocks.findFirst.mockResolvedValue(run);
    mocks.dispatchRun.mockResolvedValue({ runId: "run-2" });
});

describe("doing a run again", () => {
    it("starts the same work, by hand", async () => {
        expect(await retryRunAction({ runId: ID })).toEqual({ runId: "run-2" });
        expect(mocks.findFirst.mock.calls[0]?.[0].where).toEqual({
            id: ID,
            repo: { ownerId: "user-1" }
        });
        expect(mocks.dispatchRun).toHaveBeenCalledWith(
            expect.objectContaining({
                repo,
                trigger: "pr.opened",
                mode: "Review",
                prNumber: 7,
                parentRunId: ID,
                byHand: true
            })
        );
    });

    it("hangs a retry of a retry off the first run", async () => {
        mocks.findFirst.mockResolvedValue({ ...run, parentRunId: "first-run" });
        await retryRunAction({ runId: ID });
        expect(mocks.dispatchRun).toHaveBeenCalledWith(
            expect.objectContaining({ parentRunId: "first-run" })
        );
    });

    it.each([
        ["one that is somebody else's or gone", null, "errors.runNotFound"],
        ["one still going", { ...run, state: "running" }, "errors.runNotOver"],
        ["one that went well", { ...run, state: "succeeded" }, "errors.runNotOver"],
        ["a repository turned off", { ...run, repo: { enabled: false } }, "errors.notEnabled"],
        ["one kept without its request", { ...run, prompt: null }, "errors.runTooOld"]
    ])("refuses %s", async (_what, found, error) => {
        mocks.findFirst.mockResolvedValue(found);
        expect(await retryRunAction({ runId: ID })).toEqual({ error });
        expect(mocks.dispatchRun).not.toHaveBeenCalled();
    });

    it("refuses an id that is not one", async () => {
        expect(await retryRunAction({ runId: "7" })).toEqual({ error: "errors.checkRequest" });
        expect(mocks.findFirst).not.toHaveBeenCalled();
    });
});
