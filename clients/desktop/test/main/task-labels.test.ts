/** The names put on the main process's work for the hang watcher. */

import net from "node:net";
import { promisify } from "node:util";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { perfValue } from "@/main/perf-log";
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

    it("keeps the innermost end of a long name on the slowest unit too", () => {
        let time = 0;
        const now = () => time;
        runTask("a".repeat(90), () => runTask("fs:readFileSync", () => void (time += 900), now), now);
        const task = takeSlowestTask()?.task ?? "";
        expect(task).toHaveLength(TASK_NAME_BYTES);
        expect(task.endsWith("+fs:readFileSync")).toBe(true);
        expect(perfValue(task)).toBe(task);
    });
});

describe("the labels", () => {
    it("names a program's callback, and the listeners of its process and output", async () => {
        const target = { spawn: childProcess.spawn, execFile: childProcess.execFile };
        labelCalls(target, ["spawn", "execFile"], (_method, args) => programTask(args[0]), (args) => programTask(args[0], "child"));
        const answered = await new Promise<string>((resolve) => target.execFile(process.execPath, ["-e", "console.log(1)"], (_error, stdout) => resolve(`${current()}=${stdout.trim()}`)));
        expect(answered).toMatch(/child:other:callback=1$/);

        const seen = new Set<string>();
        const child = target.spawn(process.execPath, ["-e", "console.log(1); console.error(2)"]);
        child.stdout.on("data", () => seen.add(current()));
        child.stderr.once("data", () => seen.add(current()));
        await new Promise<void>((resolve) => child.once("close", () => {
            seen.add(current());
            resolve();
        }));
        expect([...seen].sort()).toEqual(["child:other:close", "child:other:stderr:data", "child:other:stdout:data"]);
    });

    it("names the listeners of a socket this app opens", async () => {
        const target = { connect: net.connect };
        labelCalls(target, ["connect"], (method) => `net:${method}`, () => "socket");
        const server = net.createServer((socket) => socket.end("hello"));
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        try {
            const socket = target.connect((server.address() as net.AddressInfo).port, "127.0.0.1");
            expect(await new Promise<string>((resolve) => socket.on("data", () => resolve(current())))).toBe("socket:data");
            socket.destroy();
        } finally {
            server.close();
        }
    });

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
