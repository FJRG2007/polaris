/**
 * What a scheduled pass is told about itself while it runs.
 *
 * The signal is aborted when the pass outlives its time (`scheduler.ts`), and the
 * step is the last thing the pass said it was doing, which is what the line
 * logged on that abort names.
 *
 * The same context is also held ambiently for the life of the pass, so the
 * primitives every pass ends up in - an exec into a container, a call to the
 * host daemon - can stop with it without each service between the scheduler and
 * them having to carry the signal by hand. The ports layer reads it
 * (`passSignal`) and hands it to the client explicitly; nothing below that
 * layer knows this exists.
 */

import { AsyncLocalStorage } from "node:async_hooks";

export interface JobContext {
    /** Aborted when the pass is stopped; work that honors it ends with it. */
    readonly signal: AbortSignal;
    /** Name what the pass is doing now, for the line logged if it overruns. */
    step(label: string): void;
}

const ambient = new AsyncLocalStorage<JobContext>();

/** Run `work` with `context` as the pass it belongs to. */
export function runInPass<T>(context: JobContext, work: () => Promise<T>): Promise<T> {
    return ambient.run(context, work);
}

/** The pass this code is running inside, if any. */
export function currentPass(): JobContext | undefined {
    return ambient.getStore();
}

/** `currentPass`, as the app host offers it: an installed app's job reads its
 *  pass through here, and every service the host offers is asynchronous. */
export async function passContext(): Promise<JobContext | undefined> {
    return currentPass();
}

/** The signal of the pass this code is running inside, if any. */
export function passSignal(): AbortSignal | undefined {
    return ambient.getStore()?.signal;
}
