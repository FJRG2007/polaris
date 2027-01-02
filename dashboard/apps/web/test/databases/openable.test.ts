/**
 * What the database browser offers before anybody has saved anything.
 *
 * The point of the list is that Polaris already knows these: a database it runs
 * for this account, and its own for whoever runs the instance. So the cases here
 * are the ones that decide whether that is safe - a database is offered once
 * rather than twice, Polaris' own is behind `system.manage` and never behind the
 * permission that merely opens the app, and an offered id resolves to a real
 * address only after the question behind it has been asked again.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ALICE = "11111111-1111-4111-8111-111111111111";
const DB = "aaaaaaaa-1111-4111-8111-111111111111";

/** The saved connections this account has. */
let saved: Record<string, unknown>[] = [];
/** The databases Polaris runs for it. */
let managed: Record<string, unknown>[] = [];
/** What `can` answers for `system.manage`. */
let runsTheInstance = false;
/** Connections that are somebody else's, and the ones shared with this account. */
let others: Record<string, unknown>[] = [];
let lent: string[] = [];
let provider: "postgresql" | "sqlite" = "postgresql";
let databaseUrl = "postgresql://polaris:secret@postgres:5432/polaris";

vi.mock("@polaris/db", () => ({
    prisma: {
        dataConnection: {
            findMany: async ({ where }: { where: { id?: unknown } }) =>
                where.id ? others : saved,
            findFirst: async ({ where }: { where: { id: string; ownerId?: string } }) =>
                [...saved, ...others].find(
                    (row) =>
                        row.id === where.id && (!row.ownerId || row.ownerId === where.ownerId)
                ) ?? null,
            findUnique: async ({ where }: { where: { id: string } }) =>
                [...saved, ...others].find((row) => row.id === where.id) ?? null,
            update: async () => undefined
        },
        managedDatabase: {
            findMany: async () => managed,
            findFirst: async ({ where }: { where: { id: string } }) =>
                managed.find((row) => row.id === where.id) ?? null
        }
    }
}));
vi.mock("@/lib/access/grants", () => ({
    grantedSubjects: async () => new Map(lent.map((id) => [id, "view"])),
    grantedCapability: async (_userId: string, _subject: string, id: string) =>
        lent.includes(id) ? "view" : ""
}));
vi.mock("@/lib/data/egress", async (actual) => ({
    ...(await actual<typeof import("@/lib/data/egress")>()),
    resolveEgress: async (host: string) => ({ address: host })
}));
vi.mock("@polaris/config", () => ({
    loadEnv: () => ({
        POLARIS_DB_PROVIDER: provider,
        POLARIS_DATABASE_URL: databaseUrl,
        POLARIS_MASTER_KEY: "0".repeat(64)
    })
}));
vi.mock("@polaris/auth", () => ({
    userHasPermission: async (_userId: string, permission: string) =>
        permission === "system.manage" && runsTheInstance
}));
vi.mock("@polaris/storage", () => ({
    encryptCredentials: () => ({ ciphertext: Buffer.from(""), nonce: Buffer.from(""), keyId: "k" }),
    decryptCredentials: () => ({ password: "stored" })
}));
vi.mock("@/lib/database-service", () => ({
    databaseCredentials: async () => ({ username: "app", password: "app-secret", database: "app" })
}));

const { addressOf, openAddress, listManagedOptions, listOpenable, saveConnection } = await import(
    "@/lib/data/connections"
);

/** A database Polaris runs, on the machine Polaris runs on. */
function managedRow(overrides: Record<string, unknown> = {}) {
    return {
        id: DB,
        name: "app",
        engine: "postgres",
        containerName: "polaris-app-db",
        exposePort: null,
        environment: { name: "production", project: { name: "shop" } },
        parent: null,
        target: { name: "local", kind: "local", host: null },
        ...overrides
    };
}

beforeEach(() => {
    saved = [];
    managed = [];
    runsTheInstance = false;
    others = [];
    lent = [];
    provider = "postgresql";
    databaseUrl = "postgresql://polaris:secret@postgres:5432/polaris";
});

describe("what the browser lists", () => {
    it("offers a database Polaris runs without anything having been saved", async () => {
        managed = [managedRow()];

        const list = await listOpenable(ALICE);

        expect(list).toHaveLength(1);
        expect(list[0]).toMatchObject({
            id: `managed:${DB}`,
            name: "app",
            origin: "managed",
            managedDatabaseId: DB,
            where: "shop / production",
            readOnly: true,
            note: null,
            unreachable: false
        });
    });

    it("says so rather than hiding one it cannot reach from here", async () => {
        managed = [
            managedRow({
                exposePort: null,
                target: { name: "edge", kind: "remote", host: { address: "10.0.0.4" } }
            })
        ];

        const [entry] = await listOpenable(ALICE);

        expect(entry.note).toContain("not published on a port");
        // Said as a fact as well as a sentence, so the list can mark it without
        // reading the prose.
        expect(entry.unreachable).toBe(true);
    });

    it("says a Redis cluster cannot be opened, in the list and in the form", async () => {
        managed = [managedRow({ engine: "redis", clusterMasters: 3 })];

        const [entry] = await listOpenable(ALICE);
        const [option] = await listManagedOptions(ALICE);

        expect(entry.note).toContain("A Redis cluster spreads its keys over several masters");
        expect(option.refusal).toBe(entry.note);
    });

    it("lists a database a saved connection already points at once", async () => {
        managed = [managedRow()];
        saved = [
            {
                id: "conn-1",
                name: "Shop production",
                engine: "postgres",
                managedDatabaseId: DB,
                managed: { name: "app", engine: "postgres" },
                host: null,
                port: null,
                database: null,
                username: null,
                readOnly: false,
                tls: false,
                lastUsedAt: null,
                createdAt: new Date("2026-01-01T00:00:00.000Z")
            }
        ];

        const list = await listOpenable(ALICE);

        expect(list).toHaveLength(1);
        expect(list[0]).toMatchObject({ id: "conn-1", origin: "saved", readOnly: false });
    });

    it("offers Polaris' own database only to an account that runs the instance", async () => {
        expect(await listOpenable(ALICE)).toHaveLength(0);

        runsTheInstance = true;
        const [own] = await listOpenable(ALICE);

        expect(own).toMatchObject({
            id: "polaris",
            origin: "polaris",
            engine: "postgres",
            database: "polaris",
            readOnly: true
        });
    });

    it("does not offer Polaris' own database when it is a file", async () => {
        runsTheInstance = true;
        provider = "sqlite";
        databaseUrl = "file:./polaris-dev.db";

        expect(await listOpenable(ALICE)).toHaveLength(0);
    });
});

describe("resolving an offered id", () => {
    it("keeps Polaris' own database confined to itself, and a managed one server-wide", async () => {
        runsTheInstance = true;
        managed = [managedRow()];

        expect(await addressOf(ALICE, "polaris")).toMatchObject({
            database: "polaris",
            readOnly: true,
            confined: true
        });
        expect((await addressOf(ALICE, `managed:${DB}`)).confined).toBeFalsy();
    });

    it("reads a managed database's address and credentials, read-only", async () => {
        managed = [managedRow()];

        const address = await addressOf(ALICE, `managed:${DB}`);

        expect(address).toMatchObject({
            engine: "postgres",
            host: "polaris-app-db",
            port: 5432,
            database: "app",
            username: "app",
            password: "app-secret",
            readOnly: true
        });
    });

    it("refuses to open a Redis cluster as one server, or to save a connection to one", async () => {
        managed = [managedRow({ engine: "redis", clusterMasters: 3 })];

        await expect(addressOf(ALICE, `managed:${DB}`)).rejects.toThrow(/Redis cluster/);
        await expect(
            saveConnection(ALICE, { name: "Cache", engine: "redis", managedDatabaseId: DB })
        ).rejects.toThrow(/Redis cluster/);
    });

    it("opens a single Redis as before", async () => {
        managed = [managedRow({ engine: "redis", clusterMasters: null })];

        await expect(addressOf(ALICE, `managed:${DB}`)).resolves.toMatchObject({
            engine: "redis",
            host: "polaris-app-db"
        });
    });

    it("refuses a managed id this account does not reach", async () => {
        managed = [];

        await expect(addressOf(ALICE, `managed:${DB}`)).rejects.toThrow(/not there any more/);
    });

    it("refuses Polaris' own database without system.manage", async () => {
        await expect(addressOf(ALICE, "polaris")).rejects.toThrow(/not one you can open/);

        runsTheInstance = true;
        await expect(addressOf(ALICE, "polaris")).resolves.toMatchObject({
            host: "postgres",
            port: 5432,
            database: "polaris",
            username: "polaris",
            password: "secret",
            readOnly: true
        });
    });
});

describe("a connection somebody else shared", () => {
    const BOB = "22222222-2222-4222-8222-222222222222";
    const THEIRS = "bbbbbbbb-1111-4111-8111-111111111111";
    const row = {
        id: THEIRS,
        ownerId: BOB,
        name: "Sales",
        engine: "mysql",
        host: "db.example.com",
        port: 3306,
        database: "sales",
        username: "root",
        readOnly: false,
        tls: false,
        owner: { name: "Bob" }
    };

    it("is listed by who shared it, without where it is or who it signs in as", async () => {
        others = [row];
        lent = [THEIRS];
        const [entry] = await listOpenable(ALICE);
        expect(entry).toMatchObject({ origin: "shared", name: "Sales", where: "Bob", readOnly: true });
        expect(JSON.stringify(entry)).not.toMatch(/db\.example\.com|root|3306/);
    });

    it("opens to read, on a session of the reader's own", async () => {
        others = [row];
        lent = [THEIRS];
        await expect(openAddress(ALICE, THEIRS)).resolves.toMatchObject({
            readOnly: true,
            borrowed: true,
            confined: true,
            session: { userId: ALICE, connectionId: THEIRS }
        });
    });

    it("is nobody else's once the share is gone, and never through the owner's resolver", async () => {
        others = [row];
        await expect(openAddress(ALICE, THEIRS)).rejects.toThrow("not there any more");
        lent = [THEIRS];
        await expect(addressOf(ALICE, THEIRS)).rejects.toThrow("not there any more");
    });
});
