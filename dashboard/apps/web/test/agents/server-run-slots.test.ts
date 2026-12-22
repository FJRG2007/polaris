/**
 * Server runs share the box a few at a time.
 *
 * Every pull request event started its run at once, so a handful of pushes put
 * five or six checkouts and agents on the machine Polaris serves from together:
 * the load spiked, the dashboard stopped answering and the model's plan refused
 * the burst. Past the limit a run stays queued in the database and starts when
 * a slot frees.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    busy: 0,
    waiting: [] as { id: string; repoId: string; prompt: string; repo: { repoFullName: string } }[],
    claimed: new Set<string>(),
    start: vi.fn(async (_input: { runId: string }) => undefined),
    finish: vi.fn(async () => true)
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentRun: {
            count: vi.fn(async () => state.busy),
            findMany: vi.fn(async ({ take }: { take: number }) => state.waiting.slice(0, take)),
            updateMany: vi.fn(async ({ where }: { where: { id: string } }) => {
                if (state.claimed.has(where.id)) return { count: 0 };
                state.claimed.add(where.id);
                return { count: 1 };
            })
        },
        agentRepo: { update: vi.fn(async () => ({})) }
    }
}));
vi.mock("@/lib/agents/agent-run-service", () => ({
    finishAgentRun: state.finish,
    issueRunToken: vi.fn(async () => "fresh-token")
}));
vi.mock("@/lib/agents/agent-server-executor", () => ({ startServerRun: state.start }));

import { MAX_SERVER_RUNS, startWaitingServerRuns } from "@/lib/agents/server-run-slots";

function waiting(...ids: string[]) {
    state.waiting = ids.map((id) => ({ id, repoId: "repo", prompt: `review ${id}`, repo: { repoFullName: "acme/widgets" } }));
}

describe("server run slots", () => {
    beforeEach(() => {
        state.busy = 0;
        state.claimed.clear();
        state.start.mockClear();
        state.finish.mockClear();
    });

    it("starts only as many as there is room for, oldest first", async () => {
        waiting("a", "b", "c", "d");
        const pass = await startWaitingServerRuns();
        expect(pass.started).toBe(MAX_SERVER_RUNS);
        expect(state.start.mock.calls.map((call) => call[0].runId)).toEqual(["a", "b"].slice(0, MAX_SERVER_RUNS));
    });

    it("starts nothing while the box is full", async () => {
        state.busy = MAX_SERVER_RUNS;
        waiting("a");
        expect((await startWaitingServerRuns()).started).toBe(0);
        expect(state.start).not.toHaveBeenCalled();
    });

    it("never starts one run twice when two passes overlap", async () => {
        waiting("a");
        await Promise.all([startWaitingServerRuns(), startWaitingServerRuns()]);
        expect(state.start).toHaveBeenCalledTimes(1);
    });

    it("closes a run that could not start and says why", async () => {
        waiting("a");
        state.start.mockRejectedValueOnce(new Error("no network left"));
        const pass = await startWaitingServerRuns();
        expect(pass.failed).toEqual({ a: "no network left" });
        expect(state.finish).toHaveBeenCalledWith("a", { state: "failed", error: "no network left" });
    });
});
