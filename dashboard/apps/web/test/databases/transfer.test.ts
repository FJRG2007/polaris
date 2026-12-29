/**
 * Copying what one database holds into another, in the order that keeps data
 * safe: the source is read first, what the destination held is backed up before
 * it is replaced, and a new database is only made once there is something to put
 * in it. Each end is checked for the person asking.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    order: [] as string[],
    rows: new Map<string, Record<string, unknown>>(),
    connections: new Map<string, Record<string, unknown>>(),
    busy: vi.fn(),
    managedTargetOf: vi.fn(),
    requireDatabaseAccess: vi.fn(),
    requireEnvironmentAccess: vi.fn(),
    dumpSaved: vi.fn(),
    dumpInContainer: vi.fn(),
    restoreSaved: vi.fn(),
    restoreDumpInto: vi.fn(),
    runBackup: vi.fn(),
    createDatabase: vi.fn(),
    deploy: vi.fn(),
    cleanup: vi.fn(),
    managed: { engine: "postgres", version: "17", cluster: null as unknown }
}));

vi.mock("@polaris/db", () => {
    const databaseTransfer = {
        updateMany: async () => ({ count: 0 }),
        findFirst: mocks.busy,
        create: async ({ data }: { data: Record<string, unknown> }) => {
            const id = `t${mocks.rows.size + 1}`;
            mocks.rows.set(id, { id, status: "running", ...data });
            return { id };
        },
        update: async ({ where, data }: { where: { id: string }; data: object }) =>
            Object.assign(mocks.rows.get(where.id)!, data)
    };
    const prisma = {
        databaseTransfer,
        dataConnection: {
            findFirst: async ({ where }: { where: { id: string; ownerId: string } }) => {
                const row = mocks.connections.get(where.id);
                return row?.ownerId === where.ownerId ? row : null;
            }
        },
        protectedResource: { findUnique: async () => null },
        $executeRaw: async () => 1,
        $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(prisma)
    };
    return { prisma, Prisma: {} };
});
vi.mock("@/lib/data/connections", () => ({ managedTargetOf: mocks.managedTargetOf }));
vi.mock("@/lib/deploy-project-access", () => ({
    requireDatabaseAccess: mocks.requireDatabaseAccess,
    requireEnvironmentAccess: mocks.requireEnvironmentAccess
}));
vi.mock("@/lib/deploy-target-service", () => ({
    getOrCreateLocalTarget: async () => ({ id: "local" })
}));
vi.mock("@/lib/database-service", () => ({
    createDatabase: mocks.createDatabase,
    deployDatabaseAndWait: mocks.deploy
}));
vi.mock("@/lib/backups/service", () => ({
    ensureDefaultDestinations: async () => undefined,
    runBackup: mocks.runBackup
}));
vi.mock("@/lib/backups/manage", () => ({ protectResource: async () => ({ id: "resource-1" }) }));
vi.mock("@/lib/backups/sources/databases", () => ({
    dumpInContainer: mocks.dumpInContainer,
    isDumpableEngine: (engine: string) => engine !== "seaweedfs"
}));
vi.mock("@/lib/database-ops/restore", () => ({ restoreDumpInto: mocks.restoreDumpInto }));
vi.mock("@/lib/database-ops/saved", async () => {
    const { DatabaseOperationError } = await import("@/lib/database-ops/ops");
    return {
        dumpSaved: mocks.dumpSaved,
        restoreSaved: mocks.restoreSaved,
        sameFamily: (a: string, b: string) => a === b,
        writeRefusal: (row: { readOnly: boolean }) => (row.readOnly ? "It is read-only." : null),
        assertNotOlder: (_e: string, source: string, target: string) => {
            if (Number(target) < Number(source)) throw new DatabaseOperationError("Upgrade it first.");
        }
    };
});
vi.mock("@/lib/database-ops/ops", () => ({
    DatabaseOperationError: class DatabaseOperationError extends Error {},
    instanceContext: async (id: string) => ({
        id,
        name: `managed ${id}`,
        slug: id,
        target: { id: "local" },
        container: `c-${id}`,
        own: { database: "app", username: "u", password: "p" },
        topology: { kind: "single" },
        ...mocks.managed
    }),
    startOperation: async () => ({
        id: "op",
        step: async () => undefined,
        progress: async () => undefined,
        succeed: async () => undefined,
        fail: async (error: Error) => error.message
    })
}));

const { startTransfer, versionFor } = await import("@/lib/database-ops/transfer");

const MINE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const LOCKED = "33333333-3333-4333-8333-333333333333";

/** Wait until the work that runs on after the answer has ended. */
async function ended(id: string) {
    await vi.waitFor(() => expect(mocks.rows.get(id)?.status).not.toBe("running"));
    return mocks.rows.get(id)!;
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.order.length = 0;
    mocks.rows.clear();
    mocks.managed = { engine: "postgres", version: "17", cluster: null };
    mocks.connections.clear();
    const row = (id: string, name: string, readOnly = false, ownerId = "me") =>
        mocks.connections.set(id, { id, name, engine: "postgres", readOnly, ownerId });
    row(MINE, "Shop");
    row(OTHER, "Copy");
    row(LOCKED, "Locked", true);
    const step = (name: string, answer?: unknown) => async () => {
        mocks.order.push(name);
        return answer;
    };
    const artifact = {
        path: "/tmp/copy",
        sizeBytes: 3,
        metadata: { engine: "postgres", version: "16", database: "shop" },
        cleanup: mocks.cleanup
    };
    mocks.busy.mockResolvedValue(null);
    mocks.managedTargetOf.mockImplementation(async (_u: string, id: string) =>
        id.startsWith("managed:") ? id.slice(8) : null
    );
    mocks.requireDatabaseAccess.mockResolvedValue({ ownerId: "me" });
    mocks.requireEnvironmentAccess.mockResolvedValue({ ownerId: "me" });
    mocks.dumpSaved.mockImplementation(step("read", artifact));
    mocks.dumpInContainer.mockImplementation(step("read", artifact));
    mocks.restoreSaved.mockImplementation(step("load"));
    mocks.restoreDumpInto.mockImplementation(step("load"));
    mocks.runBackup.mockImplementation(step("keep", { status: "available" }));
    mocks.createDatabase.mockImplementation(step("create", { id: "new-db" }));
    mocks.deploy.mockImplementation(step("deploy", null));
});

describe("into a database that is already there", () => {
    it("reads, backs up what is there, then replaces it", async () => {
        const { id } = await startTransfer("me", MINE, { connectionId: OTHER });
        const row = await ended(id);
        expect(row).toMatchObject({ status: "succeeded", step: "done", backupId: "resource-1" });
        expect(mocks.order).toEqual(["read", "keep", "load"]);
        expect(mocks.cleanup).toHaveBeenCalledTimes(1);
    });

    it("replaces nothing when that backup fails", async () => {
        mocks.runBackup.mockResolvedValue({ status: "failed", failures: [] });
        const { id } = await startTransfer("me", MINE, { connectionId: "managed:db-1" });
        const row = await ended(id);
        expect(row).toMatchObject({ status: "failed" });
        expect(String(row.error)).toMatch(/nothing was replaced/);
        expect(mocks.restoreDumpInto).not.toHaveBeenCalled();
        expect(mocks.cleanup).toHaveBeenCalledTimes(1);
    });

    it("refuses an older server without touching it", async () => {
        mocks.managed.version = "15";
        const { id } = await startTransfer("me", MINE, { connectionId: "managed:db-1" });
        expect((await ended(id)).error).toBe("Upgrade it first.");
        expect(mocks.order).toEqual(["read"]);
    });

    it("copies one Polaris runs out to one it does not", async () => {
        const { id } = await startTransfer("me", "managed:db-1", { connectionId: OTHER });
        expect((await ended(id)).status).toBe("succeeded");
        expect(mocks.restoreSaved).toHaveBeenCalledWith(
            "me",
            OTHER,
            // The version it runs, so an older destination can be refused.
            expect.objectContaining({ version: "17" }),
            expect.anything()
        );
    });

    it("refuses one already being copied into", async () => {
        mocks.busy.mockResolvedValue({ id: "t0" });
        await expect(startTransfer("me", MINE, { connectionId: OTHER })).rejects.toThrow(
            /already being copied into Copy/
        );
        expect(mocks.order).toEqual([]);
    });
});

describe("into a new database", () => {
    const place = { environmentId: "44444444-4444-4444-8444-444444444444", name: "Shop" };

    it("makes it only once the source was read, in the source's version", async () => {
        const { id } = await startTransfer("me", MINE, place);
        expect((await ended(id)).status).toBe("succeeded");
        expect(mocks.order).toEqual(["read", "create", "deploy", "load"]);
        expect(mocks.createDatabase).toHaveBeenCalledWith(
            "me",
            expect.objectContaining({ engine: "postgres", name: "Shop", targetId: "local" })
        );
        expect(mocks.requireEnvironmentAccess).toHaveBeenCalledWith(
            place.environmentId,
            "me",
            "databases.manage"
        );
    });

    it("makes nothing when the source cannot be read", async () => {
        mocks.dumpSaved.mockRejectedValue(new Error("ECONNREFUSED 10.0.0.1"));
        const { id } = await startTransfer("me", MINE, place);
        const row = await ended(id);
        expect(row.status).toBe("failed");
        expect(String(row.error)).not.toContain("10.0.0.1");
        expect(mocks.createDatabase).not.toHaveBeenCalled();
    });

    it("picks the version offered that can hold the source's data", () => {
        expect(versionFor("redis", "8.2")).toBe("8");
        expect(versionFor("mongo", "6.0")).toBe("6");
        expect(versionFor("postgres", "999")).toBeNull();
    });
});

describe("who may", () => {
    it.each([
        ["Polaris's own database", "polaris", OTHER, /cannot be moved from here/],
        ["itself", MINE, MINE, /into itself/],
        ["a read-only connection", MINE, LOCKED, /read-only/],
        ["a connection that is gone", MINE, "99999999-9999-4999-8999-999999999999", /not there/]
    ])("refuses %s", async (_name, from, to, why) => {
        await expect(startTransfer("me", from, { connectionId: to })).rejects.toThrow(why);
        expect(mocks.order).toEqual([]);
    });

    it("refuses somebody else's connection, and a database one may not change", async () => {
        await expect(startTransfer("them", MINE, { connectionId: OTHER })).rejects.toThrow(/not there/);
        mocks.requireDatabaseAccess.mockRejectedValue(new Error("Database not found"));
        await expect(startTransfer("me", MINE, { connectionId: "managed:x" })).rejects.toThrow();
        expect(mocks.order).toEqual([]);
    });
});
