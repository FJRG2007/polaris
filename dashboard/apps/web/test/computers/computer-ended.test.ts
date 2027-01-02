/** A session its computer no longer runs: work left alone is started again,
 *  the rest ends and says why. */

import { newFinish } from "@/lib/polar/finish";
import { newGoal } from "@/lib/polar/goals";
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
    goal: null as unknown,
    lost: [] as { id: string }[],
    asked: null as any,
    finish: vi.fn(async (..._: unknown[]) => undefined)
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentSession: {
            findUnique: async () => ({ goal: world.goal }),
            findMany: async (args: unknown) => {
                world.asked = args;
                return world.lost;
            }
        }
    }
}));
vi.mock("@/lib/agents/session-service", () => ({ finishSession: world.finish }));

const { COMPUTER_CLOSED, endLostSessions, endUnattended } = await import(
    "@/lib/computers/computer-ended"
);
const left = (over: object = {}) => ({
    ...newGoal("g1", "the task is done", Date.now(), "merge"),
    finish: newFinish("merge", Date.now()),
    ...over
});

describe("a session its computer no longer runs", () => {
    beforeEach(() => {
        world.goal = null;
        world.lost = [{ id: "s1" }];
        world.finish.mockClear();
    });

    it("is recorded as failed when it was left to finish alone, which starts it again", async () => {
        world.goal = left();
        expect(await endUnattended("s1")).toBe(true);
        expect(world.finish).toHaveBeenCalledWith("s1", "failed", COMPUTER_CLOSED);
    });

    it("is left for its sweep when the work is done and not handed in yet", async () => {
        world.goal = left({ status: "met" });
        expect(await endUnattended("s1")).toBe(true);
        await endLostSessions("r1", []);
        expect(world.finish).not.toHaveBeenCalled();
    });

    it("is not one a person was using", async () => {
        expect(await endUnattended("s1")).toBe(false);
        expect(world.finish).not.toHaveBeenCalled();
    });

    it("ends what a heartbeat no longer lists, never a start on its way", async () => {
        const now = Date.now();
        await endLostSessions("r1", ["s2"], now);
        expect(world.finish).toHaveBeenCalledWith("s1", "failed", COMPUTER_CLOSED);
        expect(world.asked.where).toMatchObject({ runnerId: "r1", place: "computer", id: { notIn: ["s2"] } });
        expect(world.asked.where.startedAt.lt.getTime()).toBeLessThan(now - 60_000);
    });
});
