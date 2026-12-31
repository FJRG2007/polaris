/**
 * A watchdog on the main process's IPC handlers: any one that holds the main
 * process for `IPC_SLOW_MS` or more is written to `perf.log` as an `ipc-slow`
 * line with its channel and how long it held it.
 *
 * Only the synchronous part is timed - from the call until the handler returns
 * (a promise, for an async one). That is the part that freezes the window; an
 * async handler waiting on the network or the disk does not. The `loop` and
 * `main-stuck` lines (`perf-log.ts`, `hang-watch.ts`) say the main process was
 * held; this says which handler held it. The handler is also named while it
 * runs (`current-task.ts`), for the hang watcher. Free of Electron, for the tests.
 */

import { runTask } from "./current-task";

/** How long a handler may hold the main process before it is written down. */
export const IPC_SLOW_MS = 1_000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Electron types its listeners' arguments as any.
type Listener = (...args: any[]) => unknown;

/** `handler`, timed: `report` hears the channel and the time when it held the thread for `slowMs` or more. */
export function timedHandler<T extends Listener>(
    channel: string,
    handler: T,
    report: (channel: string, ms: number) => void,
    slowMs: number = IPC_SLOW_MS,
    now: () => number = () => performance.now()
): T {
    return function (this: unknown, ...args: Parameters<T>) {
        const started = now();
        try {
            return runTask(`ipc:${channelLabel(channel)}`, () => handler.apply(this, args));
        } finally {
            const ms = now() - started;
            if (ms >= slowMs) report(channel, Math.round(ms));
        }
    } as T;
}

/** The part of `ipcMain` this wraps. */
export interface IpcRegistry {
    handle(channel: string, listener: Listener): void;
    handleOnce(channel: string, listener: Listener): void;
    on(channel: string, listener: Listener): unknown;
    once(channel: string, listener: Listener): unknown;
    removeListener(channel: string, listener: Listener): unknown;
    off(channel: string, listener: Listener): unknown;
}

/**
 * Times every handler registered on `ipc` from now on. A listener removed by
 * the function it was added with is still found: the timed copy is kept
 * against it. Called once, before any handler is registered.
 */
export function watchIpc(ipc: IpcRegistry, report: (channel: string, ms: number) => void, slowMs: number = IPC_SLOW_MS): void {
    const copies = new WeakMap<Listener, Map<string, Listener>>();
    const timed = (channel: string, listener: Listener): Listener => {
        const copy = timedHandler(channel, listener, report, slowMs);
        const byChannel = copies.get(listener) ?? new Map<string, Listener>();
        byChannel.set(channel, copy);
        copies.set(listener, byChannel);
        return copy;
    };
    const original = (channel: string, listener: Listener) => copies.get(listener)?.get(channel) ?? listener;
    for (const method of ["handle", "handleOnce", "on", "once"] as const) {
        const register = ipc[method].bind(ipc) as (channel: string, listener: Listener) => unknown;
        (ipc as unknown as Record<string, unknown>)[method] = (channel: string, listener: Listener) => {
            register(channel, timed(channel, listener));
            return ipc;
        };
    }
    for (const method of ["removeListener", "off"] as const) {
        const remove = ipc[method].bind(ipc) as (channel: string, listener: Listener) => unknown;
        (ipc as unknown as Record<string, unknown>)[method] = (channel: string, listener: Listener) => {
            remove(channel, original(channel, listener));
            return ipc;
        };
    }
}

/** The channel as it may be written to the log: the app's own names are short and plain. */
export function channelLabel(channel: string): string {
    return /^[\w:.-]{1,64}$/.test(channel) ? channel : "other";
}
