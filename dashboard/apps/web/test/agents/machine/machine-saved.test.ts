/** Saved machines: the per-person bound, whose they are, and what is swept. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], built: [] as unknown[], live: 0 }));
const engine = vi.hoisted(() => ({
    machineSupported: vi.fn(async () => true),
    saveEngine: vi.fn(async () => 1234),
    removeSavedImage: vi.fn(async () => undefined),
    savedImage: (tag: string) => `polaris-session-saved:${tag}`
}));

const matches = (row: Record<string, unknown>, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, value]) =>
        typeof value === "object" && value !== null ? row[key] !== (value as { not: unknown }).not : row[key] === value
    );

vi.mock("@polaris/db", () => ({
    prisma: {
        $executeRaw: async () => 0,
        agentSession: { count: async () => db.live },
        agentMachine: { findMany: async () => db.built },
        agentSavedMachine: {
            findMany: async ({ where }: { where: Record<string, unknown> }) =>
                where.OR ? db.rows : db.rows.filter((row) => matches(row, where)),
            findUnique: async ({ where }: { where: { id: string } }) => db.rows.find((row) => row.id === where.id) ?? null,
            create: async ({ data }: { data: Record<string, unknown> }) => {
                const row = { id: `r${db.rows.length}`, createdAt: new Date(), sizeBytes: null, ...data };
                db.rows.push(row);
                return row;
            },
            updateMany: async ({ where, data }: { where: Record<string, unknown>; data: object }) => {
                const found = db.rows.filter((row) => matches(row, where));
                found.forEach((row) => Object.assign(row, data));
                return { count: found.length };
            },
            deleteMany: async ({ where }: { where: { id: string } }) => {
                db.rows = db.rows.filter((row) => row.id !== where.id);
                return { count: 1 };
            }
        }
    }
}));
vi.mock("@/lib/agents/machine/engine", () => engine);
vi.mock("@/lib/agents/machine/pause", () => ({ machineTarget: async () => ({ hostId: null, name: "c" }) }));
vi.mock("@/lib/setting-store", () => ({ getSetting: async () => "2" }));

import { deleteSaved, listSaved, prepareSave, sweepSavedMachines } from "@/lib/agents/machine/saved";

const save = async (name: string, owner = "me") => {
    const prepared = await prepareSave(owner, "s", name);
    if ("refusal" in prepared) return prepared.refusal;
    await prepared.run();
    return prepared.id;
};

beforeEach(() => {
    db.rows = [];
    db.built = [];
    db.live = 0;
    vi.clearAllMocks();
});

describe("saving a machine", () => {
    it("keeps its size once the engine answers", async () => {
        await save("Tools");
        expect(await listSaved("me", null)).toMatchObject([{ name: "Tools", ready: true, sizeBytes: 1234 }]);
    });

    it("refuses a name twice, and more than the administrator allows", async () => {
        await save("Tools");
        expect(await save("tools")).toBe("duplicate");
        await save("Other");
        expect(await save("Third")).toBe("full");
        expect(await save("Third", "somebody")).toMatch(/^r/);
    });

    it("leaves nothing behind when the engine fails", async () => {
        engine.saveEngine.mockRejectedValueOnce(new Error("disk full"));
        await save("Tools");
        expect(db.rows).toHaveLength(0);
    });
});

describe("deleting and sweeping", () => {
    it("only takes the owner's", async () => {
        const id = await save("Tools");
        expect(await deleteSaved("somebody", id)).toBe(false);
        expect(await deleteSaved("me", id)).toBe(true);
        expect(db.rows).toHaveLength(0);
    });

    it("keeps one the engine still runs, and asks again later", async () => {
        const id = await save("Tools");
        engine.removeSavedImage.mockRejectedValueOnce(new Error("in use"));
        await deleteSaved("me", id);
        expect(db.rows).toHaveLength(1);
        expect(await listSaved("me", null)).toHaveLength(0);
        await sweepSavedMachines();
        expect(db.rows).toHaveLength(0);
    });

    it("keeps the step to copies while a copy is running", async () => {
        const prepared = await prepareSave("me", "s", "copy", true);
        if ("refusal" in prepared) throw new Error(prepared.refusal);
        await prepared.run();
        db.built = [{ sessionId: "child" }];
        db.live = 1;
        await sweepSavedMachines();
        expect(db.rows).toHaveLength(1);
        db.live = 0;
        await sweepSavedMachines();
        expect(db.rows).toHaveLength(0);
    });
});
