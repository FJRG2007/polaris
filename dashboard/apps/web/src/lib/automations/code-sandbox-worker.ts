/**
 * The source of the thread a Code step runs on. It is this constant, written
 * here - never the person's code, which only ever reaches QuickJS as a string
 * to evaluate inside the WebAssembly engine.
 *
 * It is a string rather than a file because a worker file is a path the
 * server bundle cannot follow; the two packages it loads are resolved by the
 * host and handed in as absolute paths.
 *
 * The thread sends back strings and numbers only: `ready` once the engine is
 * up (the host's hard deadline starts then), and one answer - the result as
 * JSON the engine itself serialized, or the error the code threw.
 *
 * With `workerData.http` on (an automation package's code action), the code
 * also has `http(request)`: the request goes to the host as a JSON string, the
 * host decides whether it may be sent (its declared hosts, the guarded fetch)
 * and answers with JSON or a sentence, and the promise the code awaits settles
 * with that. The code never holds a socket, a credential or a host object.
 */

export const CODE_WORKER_SOURCE = String.raw`"use strict";
const { parentPort, workerData } = require("node:worker_threads");
const quickjs = require(workerData.core);
const loaded = require(workerData.variant);
const variant = loaded.default || loaded;
const logs = [];
const requests = new Map();
const replies = [];
let wake = null;
parentPort.on("message", (message) => {
    if (!message || message.type !== "httpReply") return;
    replies.push(message);
    if (wake) {
        const resume = wake;
        wake = null;
        resume();
    }
});
const PRELUDE = [
    "\"use strict\";",
    "globalThis.items = JSON.parse(globalThis.__input);",
    "delete globalThis.__input;",
    "Object.freeze(globalThis.items);",
    "globalThis.$input = Object.freeze({",
    "    all: () => globalThis.items,",
    "    first: () => globalThis.items[0],",
    "    last: () => globalThis.items[globalThis.items.length - 1]",
    "});"
].join("\n");
const SERIALIZE = "(() => { const value = globalThis.__result; if (value === undefined) return undefined; return JSON.stringify(Array.isArray(value) ? value : [value]); })()";

function describe(vm, handle) {
    const dumped = vm.dump(handle);
    handle.dispose();
    if (dumped && typeof dumped === "object")
        return {
            name: typeof dumped.name === "string" ? dumped.name : "",
            message: typeof dumped.message === "string" ? dumped.message : "",
            stack: typeof dumped.stack === "string" ? dumped.stack : ""
        };
    return { name: "", message: String(dumped), stack: "" };
}

/** The host's next answer to an http call, handed to the promise the code awaits. */
async function settleNext(vm) {
    while (replies.length === 0) await new Promise((resolve) => { wake = resolve; });
    const reply = replies.shift();
    const deferred = requests.get(reply.id);
    if (!deferred) return;
    requests.delete(reply.id);
    if (reply.ok) {
        const text = vm.newString(String(reply.json));
        vm.setProp(vm.global, "__reply", text);
        text.dispose();
        const parsed = vm.evalCode("(() => { const value = JSON.parse(globalThis.__reply); delete globalThis.__reply; return value; })()", "reply.js");
        if (parsed.error) {
            deferred.reject(parsed.error);
            parsed.error.dispose();
        } else {
            deferred.resolve(parsed.value);
            parsed.value.dispose();
        }
    } else {
        const error = vm.newError(String(reply.message).slice(0, 300));
        deferred.reject(error);
        error.dispose();
    }
    // Settling disposes its resolvers; the handle went to the engine when the call returned.
    if (deferred.handle.alive) deferred.handle.dispose();
}

(async () => {
    let vm = null;
    let deadline = Infinity;
    const threw = (vm, handle) => ({ type: "threw", error: describe(vm, handle), interrupted: Date.now() >= deadline });
    let answer;
    try {
        const engine = await quickjs.newQuickJSWASMModuleFromVariant(variant);
        const runtime = engine.newRuntime();
        runtime.setMemoryLimit(workerData.memoryBytes);
        runtime.setMaxStackSize(workerData.stackBytes);
        vm = runtime.newContext();
        const consoleObject = vm.newObject();
        for (const level of ["log", "info", "warn", "error", "debug"]) {
            const fn = vm.newFunction(level, (...args) => {
                if (logs.length >= workerData.logLines) return;
                const parts = args.map((arg) => {
                    if (vm.typeof(arg) === "string") return vm.getString(arg);
                    const dumped = vm.dump(arg);
                    try {
                        const text = JSON.stringify(dumped);
                        return text === undefined ? String(dumped) : text;
                    } catch {
                        return String(dumped);
                    }
                });
                const line = parts.join(" ").slice(0, workerData.logLength);
                logs.push(level === "log" || level === "info" ? line : level + ": " + line);
            });
            vm.setProp(consoleObject, level, fn);
            fn.dispose();
        }
        vm.setProp(vm.global, "console", consoleObject);
        consoleObject.dispose();
        if (workerData.http) {
            let sent = 0;
            const http = vm.newFunction("http", (arg) => {
                const deferred = vm.newPromise();
                let request;
                try {
                    request = JSON.stringify(arg === undefined ? null : vm.dump(arg));
                } catch {
                    request = undefined;
                }
                if (sent >= workerData.httpMost || typeof request !== "string" || request.length > workerData.httpBytes) {
                    const error = vm.newError(sent >= workerData.httpMost ? "Too many requests in one run." : "The request could not be read.");
                    deferred.reject(error);
                    error.dispose();
                    return deferred.handle;
                }
                sent++;
                requests.set(sent, deferred);
                parentPort.postMessage({ type: "http", id: sent, request });
                return deferred.handle;
            });
            vm.setProp(vm.global, "http", http);
            http.dispose();
        }
        const input = vm.newString(workerData.input);
        vm.setProp(vm.global, "__input", input);
        input.dispose();
        parentPort.postMessage({ type: "ready" });
        deadline = Date.now() + workerData.timeMs;
        runtime.setInterruptHandler(quickjs.shouldInterruptAfterDeadline(deadline));
        answer = await (async () => {
            const prelude = vm.evalCode(PRELUDE, "prelude.js");
            if (prelude.error) return threw(vm, prelude.error);
            prelude.value.dispose();
            const evaluated = vm.evalCode(workerData.code, workerData.file, { strict: true });
            if (evaluated.error) return threw(vm, evaluated.error);
            const promise = evaluated.value;
            let state;
            for (;;) {
                const jobs = runtime.executePendingJobs(-1);
                if (jobs.error) {
                    promise.dispose();
                    return threw(vm, jobs.error);
                }
                state = vm.getPromiseState(promise);
                if (state.type !== "pending" || requests.size === 0) break;
                await settleNext(vm);
            }
            promise.dispose();
            if (state.type === "pending") return { type: "pending" };
            if (state.type === "rejected") return threw(vm, state.error);
            vm.setProp(vm.global, "__result", state.value);
            state.value.dispose();
            const serialized = vm.evalCode(SERIALIZE, "result.js");
            if (serialized.error) return threw(vm, serialized.error);
            const text = vm.typeof(serialized.value) === "string" ? vm.getString(serialized.value) : null;
            serialized.value.dispose();
            return { type: "done", text };
        })();
    } catch (caught) {
        answer = {
            type: "crashed",
            message: String((caught && caught.message) || caught),
            interrupted: Date.now() >= deadline
        };
    }
    parentPort.postMessage({ ...answer, logs });
})();
`;
