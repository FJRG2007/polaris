import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { channelLabel, timedHandler, watchIpc, type IpcRegistry } from "@/main/ipc-watch";

/** A clock that moves only when told to. */
function clock() {
    let time = 0;
    return { now: () => time, advance: (ms: number) => (time += ms) };
}

describe("timedHandler", () => {
    it("reports a handler that held the thread for the threshold or more, with its answer intact", () => {
        const time = clock();
        const heard: [string, number][] = [];
        const slow = timedHandler("desktop:slow", (value: number) => {
            time.advance(1_500);
            return value * 2;
        }, (channel, ms) => heard.push([channel, ms]), 1_000, time.now);
        expect(slow(21)).toBe(42);
        expect(heard).toEqual([["desktop:slow", 1_500]]);
    });

    it("stays quiet for a quick handler, and times only the synchronous part of an async one", async () => {
        const time = clock();
        const heard: string[] = [];
        const quick = timedHandler("desktop:quick", () => time.advance(10), (channel) => heard.push(channel), 1_000, time.now);
        quick();
        const waiting = timedHandler("desktop:wait", async () => {
            await new Promise((resolve) => setTimeout(resolve, 1));
            time.advance(5_000);
        }, (channel) => heard.push(channel), 1_000, time.now);
        await waiting();
        expect(heard).toEqual([]);
    });

    it("still reports a handler that throws, and rethrows", () => {
        const time = clock();
        const heard: string[] = [];
        const failing = timedHandler("desktop:fail", () => {
            time.advance(2_000);
            throw new Error("broken");
        }, (channel) => heard.push(channel), 1_000, time.now);
        expect(() => failing()).toThrow("broken");
        expect(heard).toEqual(["desktop:fail"]);
    });
});

describe("watchIpc", () => {
    it("times every listener registered after it, and removes one by the function it was added with", () => {
        const emitter = new EventEmitter();
        const handlers = new Map<string, (...args: unknown[]) => unknown>();
        const ipc = Object.assign(emitter, {
            handle: (channel: string, listener: (...args: unknown[]) => unknown) => void handlers.set(channel, listener),
            handleOnce: (channel: string, listener: (...args: unknown[]) => unknown) => void handlers.set(channel, listener)
        }) as unknown as IpcRegistry & EventEmitter;
        const heard: string[] = [];
        watchIpc(ipc, (channel) => heard.push(channel), 0);
        const listener = () => "answered";
        ipc.handle("desktop:ask", listener);
        expect(handlers.get("desktop:ask")?.()).toBe("answered");
        ipc.on("desktop:tell", listener);
        emitter.emit("desktop:tell");
        expect(heard).toEqual(["desktop:ask", "desktop:tell"]);
        ipc.removeListener("desktop:tell", listener);
        expect(emitter.listenerCount("desktop:tell")).toBe(0);
    });
});

describe("channelLabel", () => {
    it("writes the app's own channel names and nothing else", () => {
        expect(channelLabel("desktop:report-busy")).toBe("desktop:report-busy");
        expect(channelLabel("a b\nc")).toBe("other");
    });
});
