/** Pausing and resuming: what is refused, what wakes, and who may. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const probe = vi.hoisted(() => ({ output: "self 1" }));
const db = vi.hoisted(() => ({
    session: {} as Record<string, unknown>,
    machine: null as Record<string, unknown> | null,
    queued: 0
}));
const engine = vi.hoisted(() => ({
    pauseEngine: vi.fn(async () => undefined),
    unpauseEngine: vi.fn(async () => undefined),
    inspectMachine: vi.fn(async () => ({ state: "running" })),
    machineSupported: vi.fn(async () => true)
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentSession: {
            findUnique: async () => db.session,
            findFirst: async ({ where }: { where: { startedById: string } }) =>
                where.startedById === db.session.startedById ? { id: "s" } : null
        },
        agentQueuedPrompt: { count: async () => db.queued },
        agentMachine: {
            findUnique: async () => db.machine,
            findMany: async () => [],
            upsert: async ({ update }: { update: object }) => (db.machine = { ...db.machine, ...update }),
            updateMany: async ({ data }: { data: Record<string, unknown> }) => {
                db.machine = { ...db.machine, ...data };
                return { count: 1 };
            }
        }
    }
}));
vi.mock("@/lib/agents/machine/engine", () => engine);
vi.mock("@/lib/agents/session-ports", () => ({
    containerPorts: async () => ({ runIn: async () => ({ code: 0, output: probe.output }) })
}));
vi.mock("@/lib/setting-store", () => ({ getSetting: async () => null }));

import { pauseMachine, wakeMachine } from "@/lib/agents/machine/pause";
import { MachinePaused, passively } from "@/lib/agents/machine/passive";

const ID = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
    db.session = { state: "idle", goal: null, place: "local", hostId: null, containerId: "c", startedById: "me" };
    db.machine = null;
    db.queued = 0;
    probe.output = "self 1";
    vi.clearAllMocks();
});

describe("pausing", () => {
    it("freezes a machine whose turn finished", async () => {
        expect(await pauseMachine(ID, "idle")).toBeNull();
        expect(engine.pauseEngine).toHaveBeenCalledWith(null, "c");
        expect(db.machine?.pausedAt).toBeInstanceOf(Date);
    });

    it.each(["working", "waiting", "starting"])("never a %s one", async (state) => {
        db.session.state = state;
        expect(await pauseMachine(ID, "person")).toBe("running");
        expect(engine.pauseEngine).not.toHaveBeenCalled();
    });

    it("never one finishing a task, or with a message waiting", async () => {
        db.queued = 1;
        expect(await pauseMachine(ID, "idle")).toBe("queued");
    });

    it("pauses over a background command when a person asks, never by itself", async () => {
        probe.output = ["self 9", "pane 5", "proc 5 1 claude", "proc 6 5 bash -c sleep 900"].join("\n");
        expect(await pauseMachine(ID, "idle")).toBe("background");
        expect(await pauseMachine(ID, "person")).toBeNull();
        expect(engine.pauseEngine).toHaveBeenCalledOnce();
    });

    it("offers nothing on a host that does not know it", async () => {
        engine.machineSupported.mockResolvedValueOnce(false);
        expect(await pauseMachine(ID, "person")).toBe("unsupported");
    });

    it("forgets the mark when the engine refuses", async () => {
        engine.pauseEngine.mockRejectedValueOnce(new Error("no"));
        await expect(pauseMachine(ID, "person")).rejects.toThrow();
        expect(db.machine?.pausedAt).toBeNull();
    });
});

describe("resuming", () => {
    it("does nothing to a running machine", async () => {
        expect(await wakeMachine(ID)).toBe(false);
        expect(engine.unpauseEngine).not.toHaveBeenCalled();
    });

    it("resumes on use, once for two askers", async () => {
        db.machine = { pausedAt: new Date(Date.now() - 60_000) };
        const both = await Promise.all([wakeMachine(ID), wakeMachine(ID)]);
        expect(both).toEqual([true, true]);
        expect(engine.unpauseEngine).toHaveBeenCalledTimes(1);
        expect(db.machine?.pausedAt).toBeNull();
    });

    it("is not done by a read on a timer", async () => {
        db.machine = { pausedAt: new Date() };
        await expect(passively(() => wakeMachine(ID))).rejects.toBeInstanceOf(MachinePaused);
        expect(engine.unpauseEngine).not.toHaveBeenCalled();
    });
});
