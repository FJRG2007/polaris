/**
 * The Polaris database copy is written a page at a time. A database larger than
 * a JS string used to fail the whole copy with "Invalid string length" (BUG-0408).
 */

import { gunzipSync } from "node:zlib";
import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import {
    pagingOf,
    snapshotChunks,
    type SnapshotClient,
    type SnapshotModel
} from "@/lib/backups/sources/polaris-snapshot";

const hoisted = vi.hoisted(() => ({
    models: [] as unknown[],
    client: {} as Record<string, unknown>
}));

vi.mock("@polaris/db", () => ({
    get prisma() {
        return hoisted.client;
    },
    Prisma: {
        dmmf: {
            datamodel: {
                get models() {
                    return hoisted.models;
                }
            }
        }
    }
}));
vi.mock("@polaris/core", () => ({ filteredDumpArgv: vi.fn(), SHARDED_DUMP_REFUSAL: "" }));
vi.mock("@/lib/deploy/runtime", () => ({ getPorts: async () => ({}) }));
vi.mock("@/lib/database-service", () => ({ databaseClusterNodes: vi.fn(), databaseConnection: vi.fn() }));
vi.mock("@/lib/database-ops/restore", () => ({ restoreDumpInto: vi.fn() }));
vi.mock("@/lib/database-ops/ops", () => ({ instanceContext: vi.fn(), startOperation: vi.fn() }));

const idModel: SnapshotModel = {
    name: "LogLine",
    fields: [
        { name: "id", kind: "scalar", isId: true },
        { name: "size", kind: "scalar" }
    ]
};
const compositeModel: SnapshotModel = {
    name: "Member",
    fields: [
        { name: "orgId", kind: "scalar" },
        { name: "userId", kind: "scalar" },
        { name: "org", kind: "object" }
    ],
    primaryKey: { name: null, fields: ["orgId", "userId"] }
};
const keylessModel: SnapshotModel = {
    name: "Loose",
    fields: [
        { name: "a", kind: "scalar" },
        { name: "b", kind: "scalar" }
    ]
};

type Args = {
    orderBy: Record<string, string>[];
    take: number;
    skip?: number;
    cursor?: Record<string, unknown>;
};

/** A table of rows sorted by `keys`, served the way Prisma pages it. */
function fakeTable(rows: Record<string, unknown>[], keys: string[], calls: Args[], held: number[]) {
    const id = (row: Record<string, unknown>) => keys.map((key) => String(row[key]).padStart(8, "0")).join("|");
    const sorted = [...rows].sort((x, y) => id(x).localeCompare(id(y)));
    return {
        findMany: async (args: Args) => {
            calls.push(args);
            let start = args.skip && !args.cursor ? args.skip : 0;
            if (args.cursor) {
                const flat = "orgId" in args.cursor || "id" in args.cursor ? args.cursor : Object.values(args.cursor)[0];
                const at = sorted.findIndex((row) => keys.every((key) => row[key] === (flat as Record<string, unknown>)[key]));
                start = at + (args.skip ?? 0);
            }
            const page = sorted.slice(start, start + args.take);
            held.push(page.length);
            return page;
        }
    };
}

async function collect(gen: AsyncGenerator<string>): Promise<string[]> {
    const chunks: string[] = [];
    for await (const chunk of gen) chunks.push(chunk);
    return chunks;
}

describe("pagingOf", () => {
    it("orders by the id, a composite key, or every column", () => {
        expect(pagingOf(idModel).order).toEqual(["id"]);
        expect(pagingOf(compositeModel).order).toEqual(["orgId", "userId"]);
        expect(pagingOf(compositeModel).cursor?.({ orgId: "o", userId: "u" })).toEqual({
            orgId_userId: { orgId: "o", userId: "u" }
        });
        expect(pagingOf(keylessModel)).toMatchObject({ order: ["a", "b"], cursor: null });
    });
});

describe("snapshotChunks", () => {
    it("pages every model in key order and never reads a whole table", async () => {
        const calls: Args[] = [];
        const held: number[] = [];
        const lines = Array.from({ length: 2300 }, (_v, i) => ({ id: i, size: BigInt(i) * 10_000_000_000n }));
        const members = Array.from({ length: 1200 }, (_v, i) => ({ orgId: i % 7, userId: i }));
        const client: SnapshotClient = {
            logLine: fakeTable(lines, ["id"], calls, held),
            member: fakeTable(members, ["orgId", "userId"], calls, held)
        };
        const stats = { models: 0, rows: 0 };
        const chunks = await collect(snapshotChunks(client, [idModel, compositeModel], new Date(0), stats, 500));

        expect(Math.max(...held)).toBeLessThanOrEqual(500);
        expect(calls.every((call) => call.take === 500)).toBe(true);
        expect(calls[0]?.cursor).toBeUndefined();
        expect(calls.filter((call) => call.cursor).every((call) => call.skip === 1)).toBe(true);
        expect(stats).toEqual({ models: 2, rows: 3500 });
        // Many chunks, none carrying more than a page: no single huge string.
        expect(chunks.length).toBeGreaterThan(8);
        expect(Math.max(...chunks.map((chunk) => chunk.length))).toBeLessThan(500 * 120);

        const parsed = JSON.parse(chunks.join("")) as {
            format: string;
            version: number;
            tables: Record<string, { id?: number; size?: string; orgId?: number; userId?: number }[]>;
        };
        expect(parsed).toMatchObject({ format: "polaris-backup", version: 1 });
        expect(parsed.tables.LogLine?.map((row) => row.id)).toEqual(lines.map((row) => row.id));
        expect(parsed.tables.LogLine?.[7]?.size).toBe("__bigint__70000000000");
        expect(parsed.tables.Member).toHaveLength(1200);
        const keys = (parsed.tables.Member ?? []).map((row) => `${String(row.orgId).padStart(3, "0")}|${String(row.userId).padStart(5, "0")}`);
        expect(keys).toEqual([...keys].sort());
    });

    it("keeps Bytes in Buffer's JSON shape and skips models the client lacks", async () => {
        const client: SnapshotClient = {
            logLine: { findMany: async (args: unknown) => ((args as Args).cursor ? [] : [{ id: 1, size: Buffer.from([1, 2, 3]) }]) }
        };
        const stats = { models: 0, rows: 0 };
        const out = JSON.parse((await collect(snapshotChunks(client, [idModel, compositeModel], new Date(0), stats))).join(""));
        expect(out.tables.LogLine[0].size).toEqual({ type: "Buffer", data: [1, 2, 3] });
        expect(out.tables.Member).toBeUndefined();
        expect(stats.models).toBe(1);
    });

    it("walks a model with no unique key by offset, and an empty table is an empty array", async () => {
        const calls: Args[] = [];
        const rows = Array.from({ length: 7 }, (_v, i) => ({ a: i, b: i }));
        const client: SnapshotClient = {
            loose: fakeTable(rows, ["a"], calls, []),
            logLine: fakeTable([], ["id"], [], [])
        };
        const out = JSON.parse((await collect(snapshotChunks(client, [keylessModel, idModel], new Date(0), undefined, 3))).join(""));
        expect(out.tables.Loose).toHaveLength(7);
        expect(calls.map((call) => call.skip)).toEqual([0, 3, 6]);
        expect(out.tables.LogLine).toEqual([]);
    });
});

describe("polarisDatabaseSource.produce", () => {
    it("writes a gzip file that reads back as a version 1 copy", async () => {
        const calls: Args[] = [];
        hoisted.models = [idModel];
        hoisted.client = { logLine: fakeTable(Array.from({ length: 1200 }, (_v, i) => ({ id: i, size: BigInt(i) })), ["id"], calls, []) };
        const { polarisDatabaseSource } = await import("@/lib/backups/sources/databases");
        const artifact = await polarisDatabaseSource.produce({ selector: "polaris-database", ownerId: "o", name: "" } as never);
        try {
            const body = JSON.parse(gunzipSync(await readFile(artifact.path)).toString("utf8"));
            expect(body.version).toBe(1);
            expect(body.tables.LogLine).toHaveLength(1200);
            expect(artifact.metadata).toMatchObject({ format: "polaris-backup", version: 1, models: 1, rows: 1200 });
            expect(calls.length).toBe(3);
        } finally {
            await artifact.cleanup();
        }
    });
});
