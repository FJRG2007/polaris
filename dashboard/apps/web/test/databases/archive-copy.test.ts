/** The recovery history of a database, kept on another machine and brought back from it. */

import { Readable } from "node:stream";
import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const LOG_1 = "000000010000000000000001";
const LOG_3 = "000000010000000000000003";

interface Copy {
    id: string;
    databaseId: string;
    destinationId: string;
    kind: string;
    label: string;
    last: string;
    path: string;
    bytes: bigint;
}

const key = randomBytes(32);
const kept = new Map<string, Buffer>();
const notify = vi.fn(async (_notice: { event: string }) => undefined);
let copies: Copy[] = [];
let away = false;
let collected: string[] = [];
let row: Record<string, unknown> = {};
let place: Record<string, unknown> = {};
const files = new Map<string, Buffer>();
const written = new Map<string, Buffer>();

const databaseUpdate = vi.fn(async ({ data }: { data: Record<string, unknown> }) =>
    Object.assign(row, data)
);

vi.mock("@polaris/db", () => ({
    prisma: {
        managedDatabase: {
            findMany: async () => [row],
            update: databaseUpdate,
            updateMany: databaseUpdate
        },
        databaseBaseBackup: {
            findMany: async () => [
                { label: "2027-01-01T00-00-00Z", historyFile: `${LOG_1}.00000028.backup` }
            ]
        },
        backupDestination: {
            findFirst: async () => place,
            findMany: async () => [place]
        },
        databaseArchiveCopy: {
            findFirst: async () =>
                copies
                    .filter((one) => one.kind === "log")
                    .sort((a, b) => b.last.localeCompare(a.last))[0] ?? null,
            findMany: async ({ where }: { where: { kind?: string; OR?: { kind: string; label?: unknown }[] } }) =>
                // What pruning asks for is never there in these cases.
                where.OR?.some((one) => typeof one.label === "object")
                    ? []
                    : copies.filter((one) => !where.kind || one.kind === where.kind),
            create: async ({ data }: { data: Omit<Copy, "id" | "last"> & { last?: string } }) => {
                copies.push({ last: "", ...data, id: data.path });
            },
            deleteMany: async () => {
                copies = [];
            }
        }
    }
}));
vi.mock("@/lib/backups/keyring", () => ({
    sealingKey: async () => ({ id: "key-1", key }),
    keyById: async () => key
}));
vi.mock("@/lib/backups/service", () => ({ ensureDefaultDestinations: async () => undefined }));
vi.mock("@/lib/backups/own-protection", () => ({
    candidatesOf: async () => [],
    destinationFor: async () => "nas"
}));
vi.mock("@/lib/notifications/dispatch", () => ({ notify }));
vi.mock("@/lib/notifications/notice-words", () => ({ wordsFor: async () => (name: string) => name }));
vi.mock("@/lib/backups/destination", () => ({
    openDestination: async () => {
        if (away) throw new Error("the storage is away");
        return {
            put: async (path: string, body: ReadableStream<Uint8Array>, size: bigint) => {
                const bytes = Buffer.from(await new Response(body).arrayBuffer());
                expect(BigInt(bytes.length)).toBe(size);
                kept.set(path, bytes);
                return { sizeBytes: bytes.length };
            },
            get: async (path: string) => Readable.toWeb(Readable.from([kept.get(path)!])),
            remove: async (path: string) => void kept.delete(path),
            dispose: async () => undefined
        };
    }
}));
const ports = {
    readFile: async (_container: string, path: string) =>
        Readable.toWeb(Readable.from([files.get(path)!])),
    runIn: async (_container: string, argv: readonly string[]) => {
        const measured = argv.at(-1)!;
        return {
            code: 0,
            output: argv.join(" ").includes("wc -c <")
                ? String((written.get(measured) ?? files.get(measured))?.length ?? 0)
                : ""
        };
    },
    writeFile: async (_container: string, path: string, body: NodeJS.ReadableStream) => {
        const parts: Buffer[] = [];
        for await (const part of body) parts.push(Buffer.from(part as Uint8Array));
        written.set(path, Buffer.concat(parts));
    }
};
vi.mock("@/lib/database-ops/ops", () => ({
    DatabaseOperationError: class extends Error {},
    instanceContext: async () => ({ id: "db-1", ownerId: "owner-1", container: "pg" }),
    withPorts: async (_context: unknown, work: (given: typeof ports) => unknown) => work(ports),
    lastLine: (text: string) => text.trim(),
    runStep: async (_ports: unknown, container: string, command: { argv: string[]; describe: string }) =>
        command.describe === "Gathering the log to copy"
            ? (collected.shift() ?? "none")
            : (await ports.runIn(container, command.argv)).output
}));

const { copyArchives, bringArchive } = await import("@/lib/database-ops/archive-copy");

const log = randomBytes(200_000);
const base = randomBytes(65_536);

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    kept.clear();
    written.clear();
    copies = [];
    away = false;
    collected = [`${LOG_1} ${LOG_3} ${log.length}`];
    files.set("/polaris-pitr/copy.tar", log);
    files.set("/polaris-pitr/base/2027-01-01T00-00-00Z/base.tar.gz", base);
    place = { id: "nas", name: "NAS", kind: "connection", connectionId: "c", hostId: null, basePath: "" };
    row = {
        id: "db-1",
        name: "shop",
        createdAt: new Date(Date.now() - 86_400_000),
        archiveCopyTo: null,
        archiveCopiedAt: null,
        archiveLateAt: null,
        target: { kind: "ssh", hostId: "h1" },
        environment: { project: { ownerId: "owner-1" } }
    };
});

describe("the recovery history on another machine", () => {
    it("is kept encrypted and comes back as it was", async () => {
        const seal = vi.fn(async () => undefined);
        expect(await copyArchives(seal)).toEqual({ instances: 1, failed: 0 });
        expect(seal).toHaveBeenCalledTimes(1);
        expect(copies.map((one) => [one.kind, one.label, one.last])).toEqual([
            ["log", LOG_1, LOG_3],
            ["base", "2027-01-01T00-00-00Z", ""]
        ]);
        expect(row.archiveCopiedAt).toBeInstanceOf(Date);
        for (const bytes of kept.values()) {
            expect(bytes.subarray(0, 8).toString("latin1")).toBe("PLRSEAL1");
            expect(bytes.includes(log.subarray(0, 64))).toBe(false);
        }

        await bringArchive(
            "db-1",
            "2027-01-01T00-00-00Z",
            LOG_1,
            { id: "db-2", ownerId: "owner-1", container: "new" } as never,
            async () => undefined
        );
        expect(written.get("/polaris-pitr/copy.tar")!.equals(log)).toBe(true);
        expect(
            written.get("/polaris-pitr/base/2027-01-01T00-00-00Z/base.tar.gz")!.equals(base)
        ).toBe(true);
    });

    it("starts again when the database was built again", async () => {
        copies = [
            {
                id: "old",
                databaseId: "db-1",
                destinationId: "nas",
                kind: "log",
                label: LOG_3,
                last: LOG_3,
                path: "old",
                bytes: 1n
            }
        ];
        kept.set("old", Buffer.from("x"));
        collected = ["reset", `${LOG_1} ${LOG_3} ${log.length}`];
        await copyArchives(async () => undefined);
        expect(kept.has("old")).toBe(false);
        expect(copies.some((one) => one.label === LOG_1)).toBe(true);
    });

    it("says so once when the other machine is away for too long, and keeps trying", async () => {
        away = true;
        expect((await copyArchives(async () => undefined)).failed).toBeGreaterThan(0);
        await copyArchives(async () => undefined);
        expect(notify).toHaveBeenCalledTimes(1);
        expect(notify.mock.calls[0]![0].event).toBe("backups.historyLate");
        away = false;
        await copyArchives(async () => undefined);
        expect(row.archiveLateAt).toBeNull();
    });

    it("is not copied onto the machine it is already on", async () => {
        place = { ...place, kind: "local", connectionId: null };
        row.target = { kind: "local", hostId: null };
        expect(await copyArchives(async () => undefined)).toEqual({ instances: 1, failed: 0 });
        expect(copies).toEqual([]);
        expect(row.archiveCopiedAt).toBeNull();
    });
});
