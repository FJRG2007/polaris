/**
 * Typing into a terminal from the web: the sender keeps order and drops what
 * followed a failure, and the relay asks for control access, bounds the keys
 * and writes the session to the audit log.
 */

import { describe, expect, it, vi } from "vitest";
import { TERMINAL_LIMITS, createTerminalRelay } from "../../terminal-relay.mjs";
import { createKeySender, KEYS_FRAME_BYTES } from "@/app/(app)/account/terminals/key-sender";

const INSTANCE = "11111111-1111-4111-8111-111111111111";

describe("key sender", () => {
    it("sends one frame at a time, in the order typed", async () => {
        const frames: string[] = [];
        let release: (value: string) => void = () => {};
        const sender = createKeySender(
            (data) => {
                frames.push(atob(data));
                return new Promise((resolve) => (release = resolve));
            },
            () => {}
        );
        sender.push("l");
        sender.push("s");
        sender.push("\r");
        expect(frames).toEqual(["l"]);
        release("inserted");
        await vi.waitFor(() => expect(frames).toEqual(["l", "s\r"]));
    });

    it("drops the rest after a failure, splits a paste and ignores emulator replies", async () => {
        const frames: string[] = [];
        const failures: string[] = [];
        let outcome = "controlOff";
        const sender = createKeySender(
            async (data) => (frames.push(atob(data)), outcome),
            (why) => failures.push(why)
        );
        sender.push("a");
        sender.push("rm -rf x\r");
        await vi.waitFor(() => expect(failures).toEqual(["controlOff"]));
        expect(frames).toEqual(["a"]);
        outcome = "inserted";
        sender.push("\x1b[24;80R");
        sender.push("\x1b[?1;2c");
        sender.push("x".repeat(KEYS_FRAME_BYTES + 1));
        await vi.waitFor(() => expect(frames.map((one) => one.length)).toEqual([1, KEYS_FRAME_BYTES, 1]));
        sender.push("x".repeat(100_000));
        expect(failures).toEqual(["controlOff", "tooLarge"]);
    });
});

describe("relay input.keys", () => {
    async function setup(allowed: boolean) {
        const calls: Record<string, unknown>[] = [];
        const relay = createTerminalRelay({
            node: "a",
            app: async (body: Record<string, unknown>) => {
                calls.push(body);
                if (body.op === "auth")
                    return body.role === "instance"
                        ? { userId: "owner", instanceId: INSTANCE }
                        : { userId: "owner", bound: INSTANCE };
                if (body.op === "route") return { allowed, node: "a" };
                return { ok: true };
            }
        });
        const socket = () => {
            const sent: Record<string, any>[] = [];
            return { sent, bufferedAmount: 0, send: (text: string) => sent.push(JSON.parse(text)), close: () => {} };
        };
        const terminal = socket();
        const viewer = socket();
        const held = relay.accept(terminal, { role: "instance", token: "t" });
        const watching = relay.accept(viewer, { role: "viewer", token: "v" });
        held.message(JSON.stringify({ type: "hello" }));
        await vi.waitFor(() => expect(terminal.sent[0]?.type).toBe("ready"));
        const type = (data: string) =>
            watching.message(
                JSON.stringify({
                    type: "request",
                    instance: INSTANCE,
                    envelope: { request_id: "r", action: { kind: "input.keys", params: { data } } }
                })
            );
        const answer = async () => {
            await vi.waitFor(() => expect(terminal.sent.at(-1)?.type).toBe("request"));
            const id = terminal.sent.at(-1)!.id;
            held.message(JSON.stringify({ type: "response", id, envelope: { response: { status: "ok" } } }));
            terminal.sent.push({ type: "answered" });
        };
        const audits = () => calls.filter((call) => call.op === "control").map((call) => call.on);
        return { calls, terminal, viewer, watching, type, answer, audits };
    }

    it("needs control access for every frame", async () => {
        const { calls, terminal, viewer, type, audits } = await setup(false);
        type("bHM=");
        await vi.waitFor(() => expect(viewer.sent.at(-1)?.code).toBe("not_found"));
        expect(calls.find((call) => call.op === "route")?.need).toBe("control");
        expect(terminal.sent.map((frame) => frame.type)).toEqual(["ready"]);
        expect(audits()).toEqual([]);
    });

    it("logs one session from the first accepted keys to the socket closing", async () => {
        const { viewer, watching, type, answer, audits } = await setup(true);
        type("");
        await answer();
        await vi.waitFor(() => expect(viewer.sent).toHaveLength(1));
        expect(audits()).toEqual([]);
        type("bHM=");
        await answer();
        type("DQ==");
        await answer();
        await vi.waitFor(() => expect(viewer.sent).toHaveLength(3));
        expect(audits()).toEqual([true]);
        watching.close();
        expect(audits()).toEqual([true, false]);
    });

    it("refuses oversized keys before they reach the terminal", async () => {
        const { terminal, viewer, type } = await setup(true);
        type("A".repeat(TERMINAL_LIMITS.keysChars + 4));
        await vi.waitFor(() => expect(viewer.sent.at(-1)?.code).toBe("invalid"));
        expect(terminal.sent).toHaveLength(1);
    });
});
