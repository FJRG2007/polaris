// @vitest-environment node
/** The helped end of the socket, against a real viewer handshake (`renderer/support-wire`). */

import { describe, expect, it, vi } from "vitest";
import { beginViewerHandshake, readSupportHandshakeFrame, supportHandshakeFrame } from "@polaris/chat-crypto/support-session";
import {
    SUPPORT_CHANNELS,
    SUPPORT_FLAGS,
    SUPPORT_PLAINTEXT_BYTES,
    decodeSupportFrame,
    decodeSupportVideo
} from "@polaris/core/support-protocol";
import type { StreamConfig, StreamEvent } from "../../src/shared/support";
import { HostWire, SEND_QUEUE_BYTES } from "../../src/renderer/support-wire";

const config: StreamConfig = {
    url: "wss://polaris.example/api/deploy/ws/support?role=host",
    token: "t",
    secret: "56789",
    rendezvous: "1234",
    session: "11111111-1111-4111-8111-111111111111",
    origin: "https://polaris.example",
    name: "pc",
    os: "win32",
    version: "1"
};

function host() {
    const sent: (string | Uint8Array)[] = [];
    const events: StreamEvent[] = [];
    const socket = { send: vi.fn((data: string | Uint8Array) => void sent.push(data)), close: vi.fn(), bufferedAmount: 0 };
    const wire = new HostWire(config, socket, (event) => events.push(event));
    const binaries = () => sent.filter((data): data is Uint8Array => typeof data !== "string");
    const texts = () => sent.filter((data): data is string => typeof data === "string").map((data) => JSON.parse(data) as Record<string, unknown>);
    return { wire, socket, events, binaries, texts };
}

async function join(h: ReturnType<typeof host>, secret = config.secret) {
    await h.wire.message(JSON.stringify({ type: "peer", state: "joined", name: "Ada" }));
    const viewer = await beginViewerHandshake(secret, config);
    await h.wire.message(supportHandshakeFrame(viewer.hello, 0));
    const reply = h.binaries().at(-1);
    if (!reply) return null;
    const finished = await viewer.finish(readSupportHandshakeFrame(reply)).catch(() => null);
    if (!finished) return null;
    await h.wire.message(supportHandshakeFrame(finished.confirm, 1));
    return finished.cipher;
}

const chunk = (size: number, keyframe = true) => ({ keyframe, timestamp: 1000, data: new Uint8Array(size).fill(7) });

describe("the wire", () => {
    it("seals no video before Allow", async () => {
        const h = host();
        expect(await join(h)).not.toBeNull();
        expect(h.events).toEqual([{ type: "authenticated" }]);
        expect(h.wire.video(chunk(10))).toBe(false);
        await h.wire.drained();
        expect(h.binaries()).toHaveLength(1);
    });

    it("sends fragments the viewer can open and put back together after Allow", async () => {
        const h = host();
        const cipher = (await join(h))!;
        h.wire.consent("allow");
        expect(h.texts().at(-1)).toEqual({ type: "consent", decision: "allow", mode: "view" });
        expect(h.wire.video(chunk(SUPPORT_PLAINTEXT_BYTES + 100))).toBe(true);
        await h.wire.drained();
        const video = [];
        for (const frame of h.binaries().slice(1)) {
            if (decodeSupportFrame(frame).channel === SUPPORT_CHANNELS.video) video.push(await cipher.open(frame));
        }
        expect(video.map((part) => part.flags)).toEqual([SUPPORT_FLAGS.first, SUPPORT_FLAGS.last]);
        const whole = Buffer.concat(video.map((part) => part.payload));
        expect(decodeSupportVideo(whole).data).toHaveLength(SUPPORT_PLAINTEXT_BYTES + 100);
    });

    it("sends nothing while paused or backed up, and restarts on a keyframe", async () => {
        const h = host();
        await join(h);
        h.wire.consent("allow");
        h.wire.pause(true);
        expect(h.wire.video(chunk(10))).toBe(false);
        h.wire.pause(false);
        h.socket.bufferedAmount = SEND_QUEUE_BYTES + 1;
        expect(h.wire.video(chunk(10))).toBe(false);
        h.socket.bufferedAmount = 0;
        expect(h.wire.video(chunk(10, false))).toBe(false);
        expect(h.wire.video(chunk(10))).toBe(true);
    });

    it("forgets the keys and the consent when the peer leaves", async () => {
        const h = host();
        await join(h);
        h.wire.consent("allow");
        await h.wire.message(JSON.stringify({ type: "peer", state: "left" }));
        expect(h.wire.sharing).toBe(false);
        expect(h.wire.video(chunk(10))).toBe(false);
        expect(h.events.at(-1)).toEqual({ type: "peer-left" });
    });

    it("says the peer left when it dials again without its old socket closing", async () => {
        const h = host();
        await join(h);
        h.wire.consent("allow");
        await h.wire.message(JSON.stringify({ type: "peer", state: "joined", name: "Ada" }));
        expect(h.wire.sharing).toBe(false);
        expect(h.events.at(-1)).toEqual({ type: "peer-left" });
    });

    it.each([
        ["a message it does not know", (h: ReturnType<typeof host>) => h.wire.message(JSON.stringify({ type: "surprise" }))],
        ["text that is not JSON", (h: ReturnType<typeof host>) => h.wire.message("{")],
        ["another session's greeting", (h: ReturnType<typeof host>) => h.wire.message(JSON.stringify({ type: "ready", session: "22222222-2222-4222-8222-222222222222", role: "host" }))],
        ["a frame that is no frame", (h: ReturnType<typeof host>) => h.wire.message(new Uint8Array(4))],
        ["a replayed frame", async (h: ReturnType<typeof host>) => {
            const cipher = (await join(h))!;
            const frame = await cipher.seal(SUPPORT_CHANNELS.control, new TextEncoder().encode(JSON.stringify({ type: "keyframe" })), SUPPORT_FLAGS.first | SUPPORT_FLAGS.last);
            await h.wire.message(frame);
            expect(h.events.at(-1)).toEqual({ type: "authenticated" });
            await h.wire.message(frame);
        }]
    ])("tells the main process once when %s ends it", async (_name, act) => {
        const h = host();
        await act(h);
        h.wire.closed();
        expect(h.socket.close).toHaveBeenCalledOnce();
        expect(h.events.filter((event) => event.type === "closed")).toEqual([{ type: "closed", reason: "protocol" }]);
    });

    it("says why the relay turned it away", () => {
        for (const [said, reason] of [["busy", "busy"], ["unauthorized", "unauthorized"], ["replaced", "lost"], ["", "lost"]] as const) {
            const h = host();
            h.wire.closed(said);
            expect(h.events).toEqual([{ type: "closed", reason }]);
        }
    });

    it("gives up on a code after three wrong ones", async () => {
        const h = host();
        for (let guess = 0; guess < 3; guess += 1) expect(await join(h, "00000")).toBeNull();
        await join(h);
        expect(h.events).toContainEqual({ type: "closed", reason: "confirm_failed" });
        expect(h.socket.close).toHaveBeenCalled();
    });
});
