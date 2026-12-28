import { describe, expect, it, vi } from "vitest";
import type { DeviceDriver, DeviceWrite } from "../../../../places/src/lib/drivers/contract";
import {
    BATCH_LIMIT,
    QUEUE_LIMIT,
    batched,
    inOrder,
    powerSegments
} from "../../../../places/src/lib/drivers/write-batch";

const CREDENTIALS = { host: "unit.test" };
const unit = (externalId: string) => ({ externalId, kind: "light" });
const ON: Omit<DeviceWrite, "device"> = { action: "turn-on" };
const OFF: Omit<DeviceWrite, "device"> = { action: "turn-off" };
const DIM: Omit<DeviceWrite, "device"> = {
    action: "set-brightness",
    command: { action: "set-brightness", level: 40 }
};
const ok = (writes: readonly unknown[]): PromiseSettledResult<void>[] =>
    writes.map(() => ({ status: "fulfilled", value: undefined }));

function driver(parts: Partial<DeviceDriver>): DeviceDriver {
    return {
        connection: "test",
        verify: async () => undefined,
        list: async () => [],
        act: async () => undefined,
        ...parts
    };
}

describe("a queue of writes", () => {
    it("sends writes made together as one request, in order", async () => {
        const send = vi.fn(async (_: unknown, writes: readonly DeviceWrite[]) => ok(writes));
        const act = vi.fn(async () => undefined);
        const queued = batched(driver({ act, batching: { send } }));
        await Promise.all([
            queued.act(CREDENTIALS, unit("a"), "turn-on"),
            queued.act(CREDENTIALS, unit("a"), "set-brightness", DIM.command)
        ]);
        expect(act).not.toHaveBeenCalled();
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0]![1].map((write) => write.action)).toEqual([
            "turn-on",
            "set-brightness"
        ]);
    });

    it("answers each write with its own outcome", async () => {
        const queued = batched(
            driver({
                batching: {
                    send: async () => [
                        { status: "fulfilled", value: undefined },
                        { status: "rejected", reason: new Error("no") }
                    ]
                }
            })
        );
        const first = queued.act(CREDENTIALS, unit("a"), "turn-on");
        const second = queued.act(CREDENTIALS, unit("a"), "set-brightness", DIM.command);
        await expect(first).resolves.toBeUndefined();
        await expect(second).rejects.toThrow("no");
    });

    it("does not make one device wait for another, or fail with it", async () => {
        const stuck = new Promise<void>(() => undefined);
        const queued = batched(
            driver({
                act: async (_, device) => {
                    if (device.externalId === "stuck") await stuck;
                    if (device.externalId === "broken") throw new Error("broken");
                }
            })
        );
        void queued.act(CREDENTIALS, unit("stuck"), "turn-on");
        const broken = queued.act(CREDENTIALS, unit("broken"), "turn-on");
        await expect(broken).rejects.toThrow("broken");
        await expect(queued.act(CREDENTIALS, unit("fine"), "turn-on")).resolves.toBeUndefined();
    });

    it("never has two requests out for one device", async () => {
        const seen: string[] = [];
        let release!: () => void;
        const queued = batched(
            driver({
                act: async (_, __, action) => {
                    seen.push(action);
                    if (action === "lock")
                        await new Promise<void>((resolve) => (release = resolve));
                }
            }),
            0
        );
        const first = queued.act(CREDENTIALS, unit("a"), "lock");
        await vi.waitFor(() => expect(seen).toEqual(["lock"]));
        const second = queued.act(CREDENTIALS, unit("a"), "unlock");
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(seen).toEqual(["lock"]);
        release();
        await Promise.all([first, second]);
        expect(seen).toEqual(["lock", "unlock"]);
    });

    it("keeps only the last of two switches with nothing to merge", async () => {
        const act = vi.fn<DeviceDriver["act"]>(async () => undefined);
        const queued = batched(driver({ act }));
        await Promise.all([
            queued.act(CREDENTIALS, unit("a"), "turn-on"),
            queued.act(CREDENTIALS, unit("a"), "turn-off")
        ]);
        expect(act.mock.calls.map((call) => call[2])).toEqual(["turn-off"]);
    });

    it("caps a request and refuses a queue with no end", async () => {
        const sizes: number[] = [];
        const queued = batched(
            driver({
                batching: {
                    hub: true,
                    send: async (_, writes) => {
                        sizes.push(writes.length);
                        return ok(writes);
                    }
                }
            })
        );
        const results = await Promise.allSettled(
            Array.from({ length: QUEUE_LIMIT + 1 }, (_, at) =>
                queued.act(CREDENTIALS, unit(`d${at}`), "turn-on")
            )
        );
        expect(Math.max(...sizes)).toBe(BATCH_LIMIT);
        expect(sizes.reduce((sum, size) => sum + size, 0)).toBe(QUEUE_LIMIT);
        expect(results.filter((each) => each.status === "rejected")).toHaveLength(1);
    });

    it("takes writes in the order asked, however long each took to get ready", async () => {
        const send = vi.fn(async (_: unknown, writes: readonly DeviceWrite[]) => ok(writes));
        const queued = batched(driver({ batching: { send } }));
        const after = (ms: number, action: "turn-on" | "turn-off") => async () => {
            await new Promise((resolve) => setTimeout(resolve, ms));
            await queued.act(CREDENTIALS, unit("a"), action);
        };
        await inOrder([after(30, "turn-on"), after(0, "turn-off")]);
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0]![1].map((write) => write.action)).toEqual([
            "turn-on",
            "turn-off"
        ]);
    });
});

describe("folding switches and settings", () => {
    const folded = (...writes: Omit<DeviceWrite, "device">[]) =>
        powerSegments(writes.map((write) => ({ device: unit("a"), ...write }))).map((segment) => ({
            off: segment.off,
            sent: segment.writes.map((write) => write.action),
            answers: segment.indexes
        }));

    it("lets the last switch win", () => {
        expect(folded(ON, OFF)).toEqual([{ off: true, sent: ["turn-off"], answers: [0, 1] }]);
        expect(folded(OFF, DIM)).toEqual([
            { off: false, sent: ["set-brightness"], answers: [0, 1] }
        ]);
    });

    it("sends settings made before switching off first", () => {
        expect(folded(ON, DIM, OFF)).toEqual([
            { off: false, sent: ["turn-on", "set-brightness"], answers: [0, 1] },
            { off: true, sent: ["turn-off"], answers: [2] }
        ]);
    });
});
