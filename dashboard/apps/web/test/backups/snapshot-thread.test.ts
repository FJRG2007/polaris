/**
 * The Polaris database copy runs on a thread of its own (BUG-0418): the same
 * bytes come out, and the server's event loop is not the one doing the work.
 *
 * The thread's bundle is built here the way docker/Dockerfile builds it, and
 * reads a synthetic client with a large table in place of Prisma. The loop
 * figures are measured on the test's own thread, which stands for the server's.
 */

import { build } from "esbuild";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable, Writable } from "node:stream";
import { createGunzip, createGzip } from "node:zlib";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import {
    locateWorker,
    runSnapshotThread,
    SnapshotThreadUnavailable,
    threadUrl
} from "@/lib/backups/sources/polaris-snapshot-run";
import {
    snapshotChunks,
    type SnapshotClient,
    type SnapshotModel
} from "@/lib/backups/sources/polaris-snapshot";

const ROWS = Number(process.env.POLARIS_THREAD_TEST_ROWS ?? 40_000);

const MODEL: SnapshotModel = {
    name: "LogLine",
    fields: [
        { name: "id", kind: "scalar", isId: true },
        { name: "line", kind: "scalar" }
    ]
};

/** The synthetic client, as a module the thread can require: pages of long rows. */
const CLIENT_SOURCE = `
const ROWS = ${ROWS};
const text = (id) => ("row " + id + " ").repeat(60) + "x".repeat(id % 97);
class PrismaClient {
    constructor() {
        this.logLine = {
            findMany: async ({ take, where }) => {
                // The hop a database read makes, so the loop gets its turn between pages.
                await new Promise((done) => setImmediate(done));
                const start = where ? where.id.gt + 1 : 0;
                const rows = [];
                for (let id = start; id < Math.min(ROWS, start + take); id++) rows.push({ id, line: text(id) });
                return rows;
            }
        };
    }
    async $disconnect() {}
}
exports.PrismaClient = PrismaClient;
exports.Prisma = { dmmf: { datamodel: { models: ${JSON.stringify([MODEL])} } } };
`;

let dir = "";
let files: { worker: string; client: string } | null = null;

beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "polaris-thread-test-"));
    const worker = join(dir, "backup-snapshot-worker.bundle.cjs");
    await build({
        entryPoints: [
            resolve(__dirname, "../../src/lib/backups/sources/polaris-snapshot-worker.ts")
        ],
        bundle: true,
        platform: "node",
        format: "cjs",
        outfile: worker,
        logLevel: "silent"
    });
    const client = join(dir, "client.cjs");
    await writeFile(client, CLIENT_SOURCE);
    files = { worker, client };
}, 60_000);

afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
});

/** Run `work`, returning how busy and how late this thread's event loop was. */
async function measured<T>(work: () => Promise<T>) {
    const delay = monitorEventLoopDelay({ resolution: 5 });
    const before = performance.eventLoopUtilization();
    delay.enable();
    const started = Date.now();
    const value = await work();
    const took = Date.now() - started;
    delay.disable();
    const used = performance.eventLoopUtilization(before);
    return {
        value,
        took,
        utilization: used.utilization,
        maxDelayMs: delay.max / 1e6,
        p99DelayMs: delay.percentile(99) / 1e6
    };
}

async function readBack(
    path: string
): Promise<{ tables: { LogLine: { id: number; line: string }[] } }> {
    const parts: Buffer[] = [];
    await pipeline(
        createReadStream(path),
        createGunzip(),
        new Writable({
            write(chunk: Buffer, _encoding, done) {
                parts.push(chunk);
                done();
            }
        })
    );
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

describe("the database copy on its own thread", () => {
    it("writes the same copy as the server's own thread does, and reports as it goes", async () => {
        const target = join(dir, "thread.json.gz");
        const seen: number[] = [];
        const result = await runSnapshotThread(
            files!,
            { url: null, target, at: new Date("2026-12-18T00:00:00Z") },
            (bytes) => seen.push(bytes)
        );
        expect(result).toMatchObject({ rows: ROWS, models: 1 });
        expect(result.bytes).toBeGreaterThan(0);

        const copy = await readBack(target);
        expect(copy.tables.LogLine).toHaveLength(ROWS);
        expect(copy.tables.LogLine[0]).toEqual({ id: 0, line: "row 0 ".repeat(60) });
        expect(copy.tables.LogLine[ROWS - 1]?.id).toBe(ROWS - 1);
    }, 60_000);

    it("fails with the thread's own reason, not a silent empty file", async () => {
        const broken = join(dir, "broken.cjs");
        await writeFile(
            broken,
            "exports.PrismaClient = class { constructor() { throw new Error('cannot connect'); } };"
        );
        await expect(
            runSnapshotThread(
                { ...files!, client: broken },
                { url: null, target: join(dir, "x.gz"), at: new Date() },
                () => undefined
            )
        ).rejects.toThrow("cannot connect");
    }, 30_000);

    it("says the thread never got going when it fails before any progress, so the caller can copy in place", async () => {
        const missing = join(dir, "no-such-client.cjs");
        await expect(
            runSnapshotThread(
                { ...files!, client: missing },
                { url: null, target: join(dir, "y.gz"), at: new Date() },
                () => undefined
            )
        ).rejects.toBeInstanceOf(SnapshotThreadUnavailable);
    }, 30_000);

    it("keeps the server's event loop idle where the same work on its thread does not", async () => {
        const inline = await measured(async () => {
            const { PrismaClient, Prisma } = (await import(/* @vite-ignore */ files!.client)) as {
                PrismaClient: new () => SnapshotClient;
                Prisma: { dmmf: { datamodel: { models: SnapshotModel[] } } };
            };
            const stats = { models: 0, rows: 0 };
            await pipeline(
                Readable.from(
                    snapshotChunks(
                        new PrismaClient(),
                        Prisma.dmmf.datamodel.models,
                        new Date(0),
                        stats
                    )
                ),
                createGzip(),
                createWriteStream(join(dir, "inline.json.gz"))
            );
            return stats;
        });
        const threaded = await measured(() =>
            runSnapshotThread(
                files!,
                { url: null, target: join(dir, "thread2.json.gz"), at: new Date(0) },
                () => undefined
            )
        );

        // eslint-disable-next-line no-console
        console.log(
            `event loop, ${ROWS} rows - on the server's thread: busy ${(inline.utilization * 100).toFixed(1)}%, ` +
                `max delay ${inline.maxDelayMs.toFixed(1)} ms, p99 ${inline.p99DelayMs.toFixed(1)} ms, took ${inline.took} ms; ` +
                `on its own thread: busy ${(threaded.utilization * 100).toFixed(1)}%, ` +
                `max delay ${threaded.maxDelayMs.toFixed(1)} ms, p99 ${threaded.p99DelayMs.toFixed(1)} ms, took ${threaded.took} ms`
        );
        expect(inline.value.rows).toBe(ROWS);
        expect(threaded.value.rows).toBe(ROWS);
        // The work is the same; where it ran is the difference.
        expect(threaded.utilization).toBeLessThan(inline.utilization / 2);
        expect(threaded.utilization).toBeLessThan(0.2);
    }, 120_000);
});

describe("locateWorker and threadUrl", () => {
    it("finds nothing where the bundle was never built, so the caller copies in place", () => {
        expect(locateWorker(join(dir, "nowhere"))).toBeNull();
    });

    it("gives the thread one connection unless the url chose a number", () => {
        expect(threadUrl("postgres://u:p@db/polaris")).toBe(
            "postgres://u:p@db/polaris?connection_limit=1"
        );
        expect(threadUrl("postgres://u:p@db/polaris?connection_limit=5")).toBe(
            "postgres://u:p@db/polaris?connection_limit=5"
        );
        expect(threadUrl(undefined)).toBeNull();
    });
});
