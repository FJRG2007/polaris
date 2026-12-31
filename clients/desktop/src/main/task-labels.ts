/**
 * Names the main process's units of work (`current-task.ts`) from a few central
 * places instead of at every call site: timers, event listeners, and the calls
 * that are synchronous even when asked for from an `async` function (files,
 * starting a program, the shell, the system's credential store), with what a
 * started program or an opened socket answers later.
 *
 * IPC handlers are named by `ipc-watch.ts`. Free of Electron - `task-install.ts`
 * hands it Electron's objects - so the tests run it on their own.
 */

import { EventEmitter } from "node:events";
import { runTask } from "./current-task";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- wraps functions of any shape.
type AnyFunction = (...args: any[]) => any;

/** `wrapper` carrying what hangs off `original` (`util.promisify.custom` above all). */
function keeping<T extends AnyFunction>(original: AnyFunction, wrapper: T): T {
    for (const key of Reflect.ownKeys(original)) {
        if (key === "length" || key === "name" || key === "prototype") continue;
        const property = Object.getOwnPropertyDescriptor(original, key);
        if (property) Object.defineProperty(wrapper, key, property);
    }
    return wrapper;
}

/**
 * Each of `methods` on `target`, named while it runs. One that cannot be replaced
 * is left as it is. With `later`, what the call leads to is named too: a callback
 * it is given, and the listeners of the process or socket it returns.
 */
export function labelCalls(target: object, methods: readonly string[], name: (method: string, args: readonly unknown[]) => string, later?: (args: readonly unknown[]) => string): void {
    const bag = target as Record<string, unknown>;
    for (const method of methods) {
        const original = bag[method];
        if (typeof original !== "function") continue;
        const wrapper = keeping(original as AnyFunction, function (this: unknown, ...args: unknown[]) {
            const prefix = later?.(args);
            const passed = prefix === undefined ? args : args.map((arg) => (typeof arg === "function" ? labelCallback(arg as AnyFunction, `${prefix}:callback`) : arg));
            const result: unknown = runTask(name(method, args), () => (original as AnyFunction).apply(this, passed));
            if (prefix !== undefined) labelOpened(result, prefix);
            return result;
        });
        try {
            bag[method] = wrapper;
        } catch {
            // A frozen binding: that call goes unnamed.
        }
    }
}

function labelCallback(callback: AnyFunction, name: string): AnyFunction {
    return function (this: unknown, ...args: unknown[]) {
        return runTask(name, () => callback.apply(this, args));
    };
}

/** The listeners of a started process and its output, or of a socket. */
function labelOpened(opened: unknown, prefix: string): void {
    if (!(opened instanceof EventEmitter)) return;
    labelEvents(opened, prefix);
    const { stdout, stderr } = opened as { stdout?: unknown; stderr?: unknown; };
    if (stdout instanceof EventEmitter) labelEvents(stdout, `${prefix}:stdout`);
    if (stderr instanceof EventEmitter) labelEvents(stderr, `${prefix}:stderr`);
}

/** The programs this app starts itself; anything else (a person's own) is not named. */
const KNOWN_PROGRAMS = new Set(["powershell", "pwsh", "reg", "tasklist", "cmd", "explorer", "docker", "git", "schtasks", "adb", "tar", "claude"]);

/** `spawn:powershell`, from a command that may be a whole path; `child:powershell` for what it answers. */
export function programTask(command: unknown, kind: "spawn" | "child" = "spawn"): string {
    const base = typeof command === "string" ? (command.split(/[\\/]/).pop() ?? "").toLowerCase().replace(/\.exe$/, "") : "";
    return `${kind}:${KNOWN_PROGRAMS.has(base) ? base : "other"}`;
}

/** `index.js:812`: the bundle's line that asked, from a stack's first frame. */
export function callSite(stack: string | undefined): string {
    const frame = stack?.split("\n")[1] ?? "";
    const found = /([^\\/( ]+):(\d+):\d+\)?$/.exec(frame.trim());
    return found ? `${found[1]}:${found[2]}` : "-";
}

/** `setTimeout`, `setInterval` and `setImmediate` on `target`, their callbacks named by delay and caller. */
export function labelTimers(target: object): void {
    const bag = target as Record<string, unknown>;
    for (const [method, kind] of [["setTimeout", "timeout"], ["setInterval", "interval"], ["setImmediate", "immediate"]] as const) {
        const original = bag[method];
        if (typeof original !== "function") continue;
        const wrapper: AnyFunction = keeping(original as AnyFunction, function (this: unknown, callback: unknown, ...rest: unknown[]) {
            if (typeof callback !== "function") return (original as AnyFunction).call(this, callback, ...rest);
            let name: string = kind;
            // `setImmediate` is what splits long work into pieces: too frequent for a stack each.
            if (kind !== "immediate") {
                const limit = Error.stackTraceLimit;
                Error.stackTraceLimit = 1;
                const holder: { stack?: string; } = {};
                Error.captureStackTrace(holder, wrapper);
                Error.stackTraceLimit = limit;
                name = `${kind}:${Number(rest[0]) || 0}:${callSite(holder.stack)}`;
            }
            const run = function (this: unknown, ...args: unknown[]) {
                return runTask(name, () => callback.apply(this, args));
            };
            return (original as AnyFunction).call(this, run, ...rest);
        });
        bag[method] = wrapper;
    }
}

/**
 * Listeners added to `emitter` from now on are named `prefix:event`. Each copy
 * carries the original as `.listener`, which is how Node's `removeListener`
 * finds it, so removing by the function that was added keeps working.
 */
export function labelEvents(emitter: object, prefix: string): void {
    const bag = emitter as Record<string, unknown>;
    const remove = bag.removeListener as AnyFunction | undefined;
    const adders = [
        ["on", "on", false],
        ["addListener", "addListener", false],
        ["prependListener", "prependListener", false],
        ["once", "on", true],
        ["prependOnceListener", "prependListener", true]
    ] as const;
    // Read before any is replaced: `once` is built on the plain `on`.
    const originals = new Map(adders.map(([, register]) => [register, bag[register] as AnyFunction | undefined]));
    for (const [method, register, once] of adders) {
        const add = originals.get(register);
        if (!add || !remove) continue;
        bag[method] = function (this: unknown, event: string | symbol, listener: unknown) {
            if (typeof listener !== "function") return add.call(this, event, listener);
            let done = false;
            const copy: AnyFunction & { listener?: unknown; } = function (this: unknown, ...args: unknown[]) {
                if (once) {
                    if (done) return undefined;
                    done = true;
                    remove.call(emitter, event, copy);
                }
                return runTask(`${prefix}:${String(event)}`, () => listener.apply(this, args));
            };
            copy.listener = listener;
            return add.call(this, event, copy);
        };
    }
}
