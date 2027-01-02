/**
 * The agent's one way to answer on its task: asked for access again on every
 * report, and three reports a run at most.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    allowed: true,
    post: vi.fn(async (..._args: unknown[]) => undefined),
    update: vi.fn(async (..._args: unknown[]) => undefined)
}));

vi.mock("@/lib/mcp/acting-user", () => ({
    actingUser: async (id: string) => ({ id, isAdmin: false })
}));
vi.mock("@/lib/session", () => ({ sessionCan: async () => true }));
vi.mock("@/lib/tasks/access", () => {
    class TaskAccessError extends Error {}
    return {
        TaskAccessError,
        requireTask: async () => {
            if (!state.allowed) throw new TaskAccessError("no");
            return { spaceId: "space" };
        }
    };
});
vi.mock("@/lib/tasks/task-service", () => ({ updateTask: state.update }));
vi.mock("@/lib/tasks/live", () => ({ publishTaskChange: () => undefined }));
vi.mock("@/lib/comments/comments", () => ({ post: state.post }));
vi.mock("@/lib/polar/always-on/engine", () => ({
    wake: async () => ({ runId: "run" }),
    kickAlwaysOn: () => undefined
}));
vi.mock("@/lib/polar/always-on/access", () => ({ agentForUser: async () => null }));
vi.mock("@/lib/polar/always-on/db", () => ({ alwaysOnDb: () => ({}) }));

import { taskTools } from "@/lib/polar/always-on/tasks";

function reporter() {
    const report = taskTools({
        brief: { taskId: "task", spaceId: "space", name: "Ship it", text: "" },
        agentName: "Sales",
        userId: "user",
        ownerId: "user",
        onReport: () => undefined
    }).task_report!;
    return (status: string) =>
        report.execute!({ status, comment: "Looked at it." } as never, {
            toolCallId: "call",
            messages: []
        } as never) as Promise<{ ok: boolean; text: string }>;
}

beforeEach(() => {
    vi.clearAllMocks();
    state.allowed = true;
});

describe("task_report", () => {
    it("writes nothing once access was taken away during the run", async () => {
        const report = reporter();
        expect((await report("working")).ok).toBe(true);
        state.allowed = false;
        expect((await report("blocked")).ok).toBe(false);
        expect(state.post).toHaveBeenCalledOnce();
        expect(state.update).not.toHaveBeenCalled();
    });

    it("takes three reports a run and no more", async () => {
        const report = reporter();
        for (let i = 0; i < 3; i++) expect((await report("working")).ok).toBe(true);
        expect((await report("blocked")).ok).toBe(false);
        expect(state.post).toHaveBeenCalledTimes(3);
        expect(state.update).not.toHaveBeenCalled();
    });
});
