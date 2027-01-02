/** The carry-on after a server restart: once, and only with the switch on. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ probed: null as Date | null, notes: [] as string[] }));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentSession: {
            updateMany: async ({ where, data }: { where: { lastProbedAt: Date | null }; data: { lastProbedAt: Date } }) => {
                if (where.lastProbedAt !== state.probed) return { count: 0 };
                state.probed = data.lastProbedAt;
                return { count: 1 };
            }
        }
    }
}));
vi.mock("@/lib/agents/session-service", () => ({
    addSessionMessage: async (_id: string, _role: string, body: string) => void state.notes.push(body)
}));

import { newGoal } from "@/lib/polar/goals";
import { CARRY_ON_AFTER_RESTART, carryOnAfterReopen } from "@/lib/agents/carry-on";

const session = { id: "s", state: "working", autoResume: true, lastProbedAt: null };

beforeEach(() => {
    state.probed = null;
    state.notes = [];
});

describe("carrying on after a restart", () => {
    it("is asked once, however many sweeps read the same row", async () => {
        const send = vi.fn(async () => true);
        await Promise.all([carryOnAfterReopen(session, send), carryOnAfterReopen(session, send)]);
        expect(send).toHaveBeenCalledOnce();
        expect(send).toHaveBeenCalledWith("s", CARRY_ON_AFTER_RESTART);
    });

    it("asks nothing with the switch off or with no turn cut off", async () => {
        const send = vi.fn(async () => true);
        await carryOnAfterReopen({ ...session, autoResume: false }, send);
        await carryOnAfterReopen({ ...session, state: "idle" }, send);
        expect(send).not.toHaveBeenCalled();
    });

    it("carries on work left on its own with the switch off", async () => {
        const send = vi.fn(async () => true);
        const goal = newGoal("g1", "x", 0, "pull");
        await carryOnAfterReopen({ ...session, autoResume: false, goal }, send);
        expect(send).toHaveBeenCalledOnce();
    });

    it("says so when the agent did not take it", async () => {
        await carryOnAfterReopen(session, async () => false);
        await vi.waitFor(() => expect(state.notes).toHaveLength(1));
    });
});
