/**
 * A look around can only propose: its one tool leaves a proposal waiting for a
 * person, and touches nothing else.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    waiting: [] as { title: string }[],
    create: vi.fn(async (_row: { data: Record<string, unknown> }) => undefined)
}));

// Only the approvals: anything else a proposal reached for would throw.
vi.mock("@/lib/polar/always-on/db", () => ({
    alwaysOnDb: () => ({
        polarAgentApproval: { findMany: async () => state.waiting, create: state.create }
    })
}));
vi.mock("@/lib/polar/always-on/tasks", () => ({ givableTasks: async () => [] }));

import { PROPOSALS_MAX, proposalTools } from "@/lib/polar/always-on/look-around";

const tools = () =>
    proposalTools({
        agentId: "agent",
        runId: "run",
        userId: "user",
        onProposed: async () => undefined
    });
const propose = (title: string) =>
    tools().propose!.execute!({ title, work: "Do it." } as never, {
        toolCallId: "call",
        messages: []
    } as never) as Promise<{ ok: boolean }>;

beforeEach(() => {
    vi.clearAllMocks();
    state.waiting = [];
});

describe("a look around", () => {
    it("holds one tool, which leaves a proposal pending", async () => {
        expect(Object.keys(tools())).toEqual(["propose"]);
        expect((await propose("Tidy the queue")).ok).toBe(true);
        expect(state.create.mock.calls[0]![0].data).toMatchObject({
            tool: "proposal",
            status: "pending",
            title: "Tidy the queue"
        });
    });

    it("adds no repeat and nothing past the most", async () => {
        state.waiting = [{ title: "Tidy the queue" }];
        expect((await propose("Tidy the queue")).ok).toBe(false);
        state.waiting = Array.from({ length: PROPOSALS_MAX }, (_, i) => ({ title: `${i}` }));
        expect((await propose("Another")).ok).toBe(false);
        expect(state.create).not.toHaveBeenCalled();
    });
});
