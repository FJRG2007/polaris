/**
 * Running the database copy on its own thread, from the web server.
 *
 * The thread's file is a bundle built next to the server (see
 * `polaris-snapshot-worker.ts`); an install that does not have one - a
 * development checkout, an image from before it existed - gets `null` here and
 * the caller copies on the server's thread as it always did, with a warning,
 * rather than not copying at all.
 */

import { join } from "node:path";
import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";
import type { SnapshotJob, SnapshotMessage } from "./polaris-snapshot-worker";

/** Where the thread's code and the Prisma client it loads were found. */
export interface WorkerFiles {
    readonly worker: string;
    readonly client: string;
}

/** What a finished copy wrote. */
export interface SnapshotResult {
    readonly bytes: number;
    readonly rows: number;
    readonly models: number;
}

/**
 * The thread failed before it reported any progress: the generated client or
 * its engine may not load in a thread on this install, so the caller can still
 * copy on the server's own thread.
 */
export class SnapshotThreadUnavailable extends Error {
    constructor(cause: unknown) {
        super(cause instanceof Error ? cause.message : String(cause), { cause });
        this.name = "SnapshotThreadUnavailable";
    }
}

const WORKER_FILE = "backup-snapshot-worker.bundle.cjs";

/** The Next server runs from `apps/web`; a checkout runs from the repository. */
function roots(cwd: string): string[] {
    return [cwd, join(cwd, "apps", "web"), join(cwd, "dashboard", "apps", "web")];
}

/** The thread's bundle and the generated client, or null when either is missing. */
export function locateWorker(cwd: string = process.cwd()): WorkerFiles | null {
    const worker = roots(cwd)
        .map((root) => join(root, WORKER_FILE))
        .find((path) => existsSync(path));
    const client = [
        ...roots(cwd).map((root) => join(root, "generated", "client", "index.js")),
        join(cwd, "packages", "db", "generated", "client", "index.js"),
        join(cwd, "..", "..", "packages", "db", "generated", "client", "index.js"),
        join(cwd, "dashboard", "packages", "db", "generated", "client", "index.js")
    ].find((path) => existsSync(path));
    return worker && client ? { worker, client } : null;
}

/**
 * The database URL the thread connects with: one connection is all a walk
 * through the tables uses, so it does not take a share of the pool's ceiling.
 */
export function threadUrl(raw: string | undefined): string | null {
    if (!raw) return null;
    try {
        const url = new URL(raw);
        if (!url.searchParams.has("connection_limit"))
            url.searchParams.set("connection_limit", "1");
        return url.toString();
    } catch {
        return raw;
    }
}

/** Write the copy on a worker thread; `onProgress` hears about it as it goes. */
export function runSnapshotThread(
    files: WorkerFiles,
    job: { readonly url: string | null; readonly target: string; readonly at: Date },
    onProgress: (bytes: number, rows: number) => void
): Promise<SnapshotResult> {
    return new Promise<SnapshotResult>((resolve, reject) => {
        const data: SnapshotJob = {
            client: files.client,
            url: job.url,
            target: job.target,
            at: job.at.toISOString()
        };
        // Only what Prisma needs reaches the thread: no secret of the server's own.
        const env: Record<string, string> = {};
        for (const [key, value] of Object.entries(process.env)) {
            if (
                value !== undefined &&
                (key === "PATH" ||
                    key === "HOME" ||
                    key.startsWith("PRISMA_") ||
                    key === "POLARIS_DATABASE_URL")
            ) {
                env[key] = value;
            }
        }
        let settled = false;
        let reported = false;
        const settle = (finish: () => void): void => {
            if (settled) return;
            settled = true;
            finish();
        };
        const fail = (error: Error): void =>
            settle(() => reject(reported ? error : new SnapshotThreadUnavailable(error)));
        const worker = new Worker(files.worker, { workerData: data, env, execArgv: [] });
        worker.unref();
        worker.on("message", (message: SnapshotMessage) => {
            if (message.type === "progress") {
                reported = true;
                onProgress(message.bytes, message.rows);
            } else if (message.type === "done") {
                settle(() =>
                    resolve({ bytes: message.bytes, rows: message.rows, models: message.models })
                );
                void worker.terminate();
            } else {
                fail(new Error(message.message));
                void worker.terminate();
            }
        });
        worker.on("error", (error) => fail(error));
        worker.on("exit", (code) => fail(new Error(`The copy thread stopped (${code})`)));
    });
}
