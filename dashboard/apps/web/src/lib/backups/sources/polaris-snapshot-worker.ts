/**
 * The thread that writes the Polaris database copy.
 *
 * Reading five million rows through Prisma, turning each into JSON and
 * compressing the lot is CPU work, and on the web server's own thread it is
 * every dashboard page waiting behind it. This runs in a `worker_threads`
 * worker with a Prisma client of its own, so the server's event loop never sees
 * any of it; the only thing that crosses back is a progress message a second.
 *
 * Bundled by esbuild into `backup-snapshot-worker.bundle.cjs` (docker/Dockerfile)
 * because a worker file is a path the Next server bundle cannot follow. It is
 * given the path of the generated Prisma client rather than importing it, for the
 * same reason, and takes nothing from the environment but what `workerData` names.
 */

import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { createGzip } from "node:zlib";
import { createWriteStream } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import {
    snapshotChunks,
    type SnapshotClient,
    type SnapshotModel,
    type SnapshotStats
} from "./polaris-snapshot";

/** What the host hands the thread. */
export interface SnapshotJob {
    /** Absolute path of the generated Prisma client's entry. */
    readonly client: string;
    readonly url: string | null;
    readonly target: string;
    readonly at: string;
}

/** What the thread says back. */
export type SnapshotMessage =
    | { readonly type: "progress"; readonly bytes: number; readonly rows: number }
    | {
          readonly type: "done";
          readonly bytes: number;
          readonly rows: number;
          readonly models: number;
      }
    | { readonly type: "error"; readonly message: string };

interface ClientModule {
    PrismaClient: new (options?: unknown) => SnapshotClient & { $disconnect(): Promise<void> };
    Prisma: { dmmf: { datamodel: { models: SnapshotModel[] } } };
}

/** How often the host hears how far the file has got. */
const REPORT_EVERY_MS = 1_000;

async function run(job: SnapshotJob): Promise<void> {
    const port = parentPort;
    if (!port) throw new Error("This runs in a worker thread");
    const post = (message: SnapshotMessage): void => port.postMessage(message);
    const mod = require(job.client) as ClientModule;
    const prisma = job.url
        ? new mod.PrismaClient({ datasources: { db: { url: job.url } } })
        : new mod.PrismaClient();
    const stats: SnapshotStats = { models: 0, rows: 0 };
    const file = createWriteStream(job.target);
    const timer = setInterval(
        () => post({ type: "progress", bytes: file.bytesWritten, rows: stats.rows }),
        REPORT_EVERY_MS
    );
    try {
        await pipeline(
            Readable.from(
                snapshotChunks(prisma, mod.Prisma.dmmf.datamodel.models, new Date(job.at), stats)
            ),
            createGzip(),
            file
        );
    } finally {
        clearInterval(timer);
        await prisma.$disconnect().catch(() => undefined);
    }
    post({ type: "done", bytes: file.bytesWritten, rows: stats.rows, models: stats.models });
}

if (parentPort) {
    run(workerData as SnapshotJob).catch((error: unknown) => {
        parentPort?.postMessage({
            type: "error",
            message: error instanceof Error ? error.message : "The database copy failed"
        } satisfies SnapshotMessage);
    });
}
