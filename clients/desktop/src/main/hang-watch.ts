/**
 * The main process stuck, written down by a thread of its own.
 *
 * `perf.log`'s `loop` line (`perf-log.ts`) is written by the main process once
 * it is free again, so a main process that never comes back - and is ended from
 * the Task Manager - leaves nothing. Here the main process bumps a shared counter
 * every second, and a worker thread that does nothing else reads it: a counter
 * that stops moving is a `main-stuck` line while it is still stuck, at 5 s,
 * 30 s, 2 min and 10 min, and `main-back` once it moves again. A `main-stuck`
 * with no `main-back` after it, and the next line a `start`, is a main process
 * that never recovered.
 *
 * Both lines carry `task=`, the unit of work that held the thread when it was
 * found stuck (`current-task.ts`), and `last=`, the last one before it that took
 * a while. `task=none` is time spent outside every named unit, which does not
 * clear the app's own code: after an `await`, a callback nothing names (sockets
 * accepted by a server, responses, file streams, `webRequest`, protocols, menus),
 * Electron or Chromium themselves, or collecting memory.
 *
 * A watcher that was itself paused - the computer asleep - starts its count
 * over instead of calling the main process stuck.
 *
 * The worker runs from source (`eval`), not from a file: a worker cannot load a
 * script from inside `app.asar`, and a script unpacked beside it would sit
 * outside the archive's integrity check. The source is this file's own constant,
 * never data. Free of Electron, so the tests run the worker itself.
 */

import { Worker } from "node:worker_threads";
import { TASK_NAME_BYTES, TASK_SLOTS, taskBuffer } from "./current-task";

/** How often the main process bumps the counter, and the watcher reads it. */
export const HANG_BEAT_MS = 1_000;

/** How long a still counter has been still at each `main-stuck` line. */
export const HANG_STUCK_MS: readonly number[] = [5_000, 30_000, 120_000, 600_000];

export interface HangWatchData {
    readonly shared: SharedArrayBuffer;
    readonly tasks: SharedArrayBuffer;
    readonly slots: { readonly current: number; readonly last: number; };
    readonly nameBytes: number;
    readonly file: string;
    readonly beatMs: number;
    readonly steps: readonly number[];
}

/** The worker: plain CommonJS, the same line format as `perfLine`. */
export const HANG_WATCH_SOURCE = `
const { workerData } = require("node:worker_threads");
const { appendFile } = require("node:fs/promises");
const { shared, tasks, slots, nameBytes, file, beatMs, steps } = workerData;
const counter = new Int32Array(shared);
let beat = Atomics.load(counter, 0);
let movedAt = Date.now();
let lookedAt = movedAt;
let reported = 0;
let blamed = "";
const nameAt = (offset) => {
    const length = Math.min(Atomics.load(new Int32Array(tasks, offset, 1), 0), nameBytes);
    return length > 0 ? Buffer.from(new Uint8Array(tasks, offset + 4, length).slice()).toString("latin1") : "none";
};
const write = (event, ms) => appendFile(file, new Date().toISOString() + " " + event + " ms=" + Math.round(ms) + blamed + "\\n").catch(() => undefined);
setInterval(() => {
    const now = Date.now();
    const paused = now - lookedAt > beatMs * 3;
    lookedAt = now;
    const seen = Atomics.load(counter, 0);
    if (seen !== beat) {
        if (reported > 0) write("main-back", now - movedAt);
        beat = seen;
        movedAt = now;
        reported = 0;
        return;
    }
    if (paused) {
        movedAt = now;
        return;
    }
    const next = steps[reported];
    if (next === undefined || now - movedAt < next) return;
    reported += 1;
    blamed = " task=" + nameAt(slots.current) + " last=" + nameAt(slots.last);
    write("main-stuck", now - movedAt);
}, beatMs);
`;

/** A running watch: `stop` ends the worker and the beat (the tests). */
export interface HangWatch {
    readonly worker: Worker;
    readonly counter: Int32Array;
    stop(): Promise<void>;
}

/**
 * The main process's side: start the worker and bump its counter every beat.
 * Null when the worker cannot start; never throws.
 */
export function startHangWatch(file: string, beatMs: number = HANG_BEAT_MS, steps: readonly number[] = HANG_STUCK_MS): HangWatch | null {
    const shared = new SharedArrayBuffer(4);
    const counter = new Int32Array(shared);
    let worker: Worker;
    try {
        worker = new Worker(HANG_WATCH_SOURCE, { eval: true, workerData: { shared, tasks: taskBuffer, slots: TASK_SLOTS, nameBytes: TASK_NAME_BYTES, file, beatMs, steps: [...steps] } satisfies HangWatchData });
    } catch {
        return null;
    }
    // A watcher that fails costs the app nothing, and never keeps it from quitting.
    worker.on("error", () => undefined);
    worker.unref();
    const timer = setInterval(() => Atomics.add(counter, 0, 1), beatMs);
    timer.unref();
    return {
        worker,
        counter,
        stop: async () => {
            clearInterval(timer);
            await worker.terminate();
        }
    };
}
