/**
 * A run of several tasks left to finish on its own: a worker whose work
 * reached its end is done without having to say so, and one whose machine
 * ended is not given up while it can be started again.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { newGoal } from "@/lib/polar/goals";
import type { FinishMode, FinishStatus } from "@/lib/polar/finish";

const world = vi.hoisted(() => ({
    session: { id: "s1", state: "idle", goal: null as unknown },
    changes: [] as Record<string, unknown>[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentOrchestrationRun: {
            findUnique: async () => ({
                id: "r1",
                status: "active",
                ownerId: "u1",
                repoId: "repo",
                baseRef: "",
                cli: "claude",
                maxConcurrent: 3,
                coordinatorSessionId: null,
                finish: "merge"
            }),
            updateMany: async () => ({ count: 1 })
        },
        agentOrchestrationTask: {
            findMany: async () => [
                {
                    id: "t1",
                    title: "One",
                    spec: "",
                    status: world.changes.length ? world.changes[0]!.status : "dispatched",
                    blockedBy: null,
                    dependsOn: [],
                    depth: 0,
                    sessionId: "s1",
                    gateQuestion: null,
                    gateResolution: null,
                    createdAt: new Date(0)
                }
            ],
            updateMany: async ({ data }: { data: Record<string, unknown> }) => {
                world.changes.push(data);
                return { count: 1 };
            }
        },
        agentSession: { findMany: async () => [world.session], count: async () => 0 }
    }
}));
vi.mock("@/lib/agents/session-queue", () => ({}));
vi.mock("@/lib/agents/session-runtime", () => ({}));
vi.mock("@/lib/agents/session-service", () => ({ SessionRefusal: class extends Error {} }));
vi.mock("@/lib/agents/session-api", () => ({}));
vi.mock("@/lib/agents/task-items", () => ({}));

const { advanceRun } = await import("@/lib/agents/orchestration-service");

function given(state: string, mode: FinishMode, status: FinishStatus) {
    const goal = newGoal("g", "x", 0, mode);
    world.session = {
        id: "s1",
        state,
        goal: { ...goal, finish: { ...goal.finish!, status, number: 7 } }
    };
}

beforeEach(() => {
    world.changes = [];
});

describe("a run left to finish on its own", () => {
    it.each([
        ["pull", "opened", "completed"],
        ["merge", "merged", "completed"],
        ["branch", "saved", "completed"],
        ["merge", "stopped", "failed"]
    ] as const)("%s that ended %s leaves its task %s", async (mode, status, task) => {
        given("idle", mode, status);
        await advanceRun("r1");
        expect(world.changes[0]).toMatchObject({ status: task });
    });

    it("waits for a merge the next task needs", async () => {
        given("idle", "merge", "opened");
        await advanceRun("r1");
        expect(world.changes).toEqual([]);
    });

    it("keeps a worker whose machine ended, and lets go of one a person stopped", async () => {
        given("failed", "pull", "working");
        await advanceRun("r1");
        expect(world.changes).toEqual([]);
        given("stopped", "pull", "working");
        await advanceRun("r1");
        expect(world.changes[0]).toMatchObject({ status: "failed" });
    });
});
