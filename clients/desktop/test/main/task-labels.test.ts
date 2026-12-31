/** The names put on the main process's work for the hang watcher. */

import { promisify } from "node:util";
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callSite, labelCalls, labelEvents, labelTimers, programTask } from "@/main/task-labels";
import { runTask, TASK_NAME_BYTES, TASK_SLOTS, taskBuffer, takeSlowestTask } from "@/main/current-task";

function current(): string {
    const length = new Int32Array(taskBuffer, TASK_SLOTS.current, 1)[0]!;
    return Buffer.from(new Uint8Array(taskBuffer, TASK_SLOTS.current + 4, length).slice()).toString("latin1");
}

beforeEach(() => void takeSlowestTask());

describe("the running task", () => {
    it("is named while it runs, nested, and cleared after, even on a throw", () => {
        runTask("outer", () => {
            runTask("inner", () => expect(current()).toBe("outer+inner"));
            expect(current()).toBe("outer");
        });
        expect(() => runTask("fails", () => { throw new Error("no"); })).toThrow("no");
        expect(current()).toBe("");
    });

    it("keeps the innermost end of a long name, with nothing that could be a path", () => {
        runTask("C:\\Users\\somebody\\x", () => expect(current()).not.toContain("\\"));
        runTask("a".repeat(90), () => runTask("fs:readFileSync", () => {
            expect(current()).toHaveLength(TASK_NAME_BYTES);
            expect(current().endsWith("+fs:readFileSync")).toBe(true);
        }));
    });

    it("answers the slowest unit once, the inner one when it is nearly all of it", () => {
        let time = 0;
        const now = () => time;
        runTask("outer", () => runTask("inner", () => void (time += 900), now), now);
        expect(takeSlowestTask()).toEqual({ task: "outer+inner", ms: 900 });
        expect(takeSlowestTask()).toBeNull();
    });
});

describe("the labels", () => {
    it("names a call and keeps its promisified form", async () => {
        const read = Object.assign(() => current(), { [promisify.custom]: async () => "custom" });
        const target = { read };
        labelCalls(target, ["read", "missing"], (method) => `fs:${method}`);
        expect(target.read()).toBe("fs:read");
        await expect(promisify(target.read)()).resolves.toBe("custom");
    });

    it("names only the programs this app starts itself", () => {
        expect(programTask("C:\\Windows\\System32\\reg.exe")).toBe("spawn:reg");
        expect(programTask("C:\\Games\\private-thing.exe")).toBe("spawn:other");
    });

    it("names a timer's callback by its delay", async () => {
        const target = { setTimeout: globalThis.setTimeout };
        labelTimers(target);
        const seen = await new Promise<string>((resolve) => target.setTimeout(() => resolve(current()), 1));
        expect(seen).toMatch(/^timeout:1:/);
        expect(callSite("Error\n    at start (C:\\app\\dist\\main\\index.js:812:5)")).toBe("index.js:812");
    });

    it("names listeners, which are still removed by the function that was added", () => {
        const emitter = new EventEmitter();
        labelEvents(emitter, "contents");
        const listener = vi.fn(() => current());
        const single = vi.fn();
        emitter.on("did-finish-load", listener);
        emitter.once("blur", single);
        emitter.emit("did-finish-load");
        emitter.emit("blur");
        emitter.emit("blur");
        expect(listener).toHaveReturnedWith("contents:did-finish-load");
        expect(single).toHaveBeenCalledTimes(1);
        emitter.removeListener("did-finish-load", listener);
        const dropped = vi.fn();
        emitter.once("blur", dropped);
        emitter.off("blur", dropped);
        expect(emitter.listenerCount("did-finish-load") + emitter.listenerCount("blur")).toBe(0);
    });
});
