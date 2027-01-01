/** An app event reaches every agent listening for it, however many there are. */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Agent {
    id: string;
    ownerId: string;
}

const state = vi.hoisted(() => ({
    agents: [] as unknown[],
    reads: [] as number[],
    wake: vi.fn(async (_wake: { agentId: string }) => ({ runId: "run" })),
    kick: vi.fn()
}));

vi.mock("@/lib/polar/always-on/engine", () => ({ wake: state.wake, kickAlwaysOn: state.kick }));
vi.mock("@/lib/polar/always-on/db", () => ({
    alwaysOnDb: () => ({
        polarAgent: {
            findMany: async ({ where, take }: { where: { id?: { gt: string } }; take: number }) => {
                const page = (state.agents as Agent[])
                    .filter((agent) => !where.id || agent.id > where.id.gt)
                    .slice(0, take);
                state.reads.push(page.length);
                return page;
            }
        }
    })
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        user: {
            findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
                where.id.in.filter((id) => id !== "banned").map((id) => ({ id, isAdmin: false }))
        }
    }
}));

import { wakeAgentsForEvent } from "@/lib/polar/always-on/triggers";

const agents = (count: number, owner: (index: number) => string): Agent[] =>
    Array.from({ length: count }, (_, index) => ({
        id: String(index).padStart(6, "0"),
        ownerId: owner(index)
    }));

beforeEach(() => {
    vi.clearAllMocks();
    state.reads = [];
});

describe("an event agents listen for", () => {
    it("wakes every one of them, past a page", async () => {
        state.agents = agents(1050, (index) => `owner-${index}`);
        expect(
            await wakeAgentsForEvent(
                "mail.received",
                {},
                { key: "1", mayReceive: async () => true }
            )
        ).toBe(1050);
        expect(new Set(state.wake.mock.calls.map(([each]) => each.agentId)).size).toBe(1050);
        expect(Math.max(...state.reads)).toBeLessThan(1050);
        expect(state.kick).toHaveBeenCalledOnce();
    });

    it("asks about each owner once, and wakes none that may not receive it", async () => {
        state.agents = agents(300, (index) => ["allowed", "refused", "banned"][index % 3]!);
        const mayReceive = vi.fn(async (owner: { id: string }) => owner.id === "allowed");
        expect(await wakeAgentsForEvent("mail.received", {}, { key: "1", mayReceive })).toBe(100);
        expect(mayReceive).toHaveBeenCalledTimes(2);
    });
});
