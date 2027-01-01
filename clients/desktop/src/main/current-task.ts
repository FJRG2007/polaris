/**
 * What the main process is doing right now, kept in shared memory so the hang
 * watcher's thread (`hang-watch.ts`) can name it while the main thread is stuck.
 *
 * Every unit of work is run through `runTask`: its name is written before it and
 * taken back after it, nested names joined with `+`
 * (`ipc:desktop:launch+fs:readFileSync`). Only synchronous time is covered - the
 * part that holds the thread. What runs after an `await` is named only by the
 * calls it makes (`task-labels.ts`). Free of Electron, for the tests.
 */

/** The most bytes of a name; the innermost end is kept. */
export const TASK_NAME_BYTES = 96;

/** A unit this short is not worth remembering as the last one. */
export const TASK_LAST_MIN_MS = 20;

/** How much longer an enclosing unit must take to replace the inner one as the slowest. */
const OUTER_MARGIN_MS = 50;

/** One slot: a length, then the bytes. */
const SLOT_BYTES = 4 + TASK_NAME_BYTES;

/** Where each name sits in the buffer: the running one, and the last that took a while. */
export const TASK_SLOTS = { current: 0, last: SLOT_BYTES } as const;

export const taskBuffer = new SharedArrayBuffer(SLOT_BYTES * 2);

const stack: string[] = [];
let slowest: { readonly task: string; readonly ms: number; } | null = null;

function write(offset: number, name: string): void {
    const length = new Int32Array(taskBuffer, offset, 1);
    const bytes = new Uint8Array(taskBuffer, offset + 4, TASK_NAME_BYTES);
    const count = Math.min(name.length, TASK_NAME_BYTES);
    const from = name.length - count;
    // Names are ASCII by construction (`taskName`), one byte a character.
    for (let index = 0; index < count; index += 1) bytes[index] = name.charCodeAt(from + index);
    Atomics.store(length, 0, count);
}

/** A name as it may reach the log: short tokens, never a path or an address. */
export function taskName(name: string): string {
    return name.replace(/[^A-Za-z0-9_.:+-]/g, "_").slice(0, TASK_NAME_BYTES);
}

/** `work`, named while it holds the thread. */
export function runTask<T>(name: string, work: () => T, now: () => number = () => performance.now()): T {
    stack.push(taskName(name));
    const task = stack.join("+");
    write(TASK_SLOTS.current, task);
    const started = now();
    try {
        return work();
    } finally {
        const ms = now() - started;
        stack.pop();
        write(TASK_SLOTS.current, stack.join("+"));
        if (ms >= TASK_LAST_MIN_MS) write(TASK_SLOTS.last, task);
        const inside = slowest?.task.startsWith(`${task}+`) ?? false;
        if (!slowest || ms > slowest.ms + (inside ? OUTER_MARGIN_MS : 0)) slowest = { task, ms };
    }
}

/** The longest unit since the last ask, its name cut as the shared one is, then a fresh count. */
export function takeSlowestTask(): { readonly task: string; readonly ms: number; } | null {
    const taken = slowest;
    slowest = null;
    return taken && { task: taken.task.slice(-TASK_NAME_BYTES), ms: taken.ms };
}
