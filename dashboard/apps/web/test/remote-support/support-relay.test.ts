/**
 * The sidecar's remote-support relay (`support-relay.mjs`) with fake sockets:
 * who gets in, how the two ends of a session meet, that nothing but the
 * handshake crosses before the host says Allow, and every limit - frame size,
 * frame rate, byte rate, slow readers, sessions per node and per account, the
 * hello, pairing and idle deadlines, and the standing check.
 *
 * The last test runs the real end-to-end handshake and frames from
 * `@polaris/chat-crypto` through the relay, so the relay is shown carrying the
 * actual wire format and never able to read it.
 */

import { describe, expect, it, vi } from "vitest";
import * as protocol from "@polaris/core/support-protocol";
import * as crypto from "@polaris/chat-crypto/support-session";
import {
    CHANNELS,
    END_REASONS,
    SUPPORT_CLOSE,
    SUPPORT_LIMITS,
    createSupportRelay
} from "../../support-relay.mjs";

const SESSION = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const HELPER = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a50";
const HELPED = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51";

class FakeSocket {
    bufferedAmount = 0;
    text: Record<string, unknown>[] = [];
    binary: Uint8Array[] = [];
    closed: { code: number; reason: string } | null = null;
    send(data: string | Uint8Array) {
        if (typeof data === "string") this.text.push(JSON.parse(data));
        else this.binary.push(new Uint8Array(data));
    }
    close(code: number, reason: string) {
        this.closed = { code, reason };
    }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const json = (value: unknown) => Buffer.from(JSON.stringify(value));
const frame = (channel: number, size = 32) => {
    const bytes = new Uint8Array(protocol.SUPPORT_HEADER_BYTES + size);
    bytes[0] = 1;
    bytes[1] = channel;
    bytes[2] = 3;
    return Buffer.from(bytes);
};

type Admit = { sessionId: string; role: string; userId: string } | null;

function setup(admit?: (token: string, role: string) => Admit) {
    let at = 1_000;
    const calls: Record<string, unknown>[] = [];
    const standing: string[] = [];
    const app = vi.fn(async (body: Record<string, unknown>) => {
        calls.push(body);
        if (body.op === "admit") {
            const token = body.token as string;
            const role = body.role as string;
            if (admit) return admit(token, role);
            if (!token.startsWith("good")) return null;
            const [, sessionId = SESSION] = token.split(":");
            return { sessionId, role, userId: role === "viewer" ? HELPER : HELPED };
        }
        if (body.op === "standing") return { ended: standing };
        return { ok: true };
    });
    const relay = createSupportRelay({ app, now: () => at, log: () => {} });
    return { relay, app, calls, standing, advance: (ms: number) => (at += ms) };
}

async function dial(relay: ReturnType<typeof createSupportRelay>, role: string, token = "good") {
    const socket = new FakeSocket();
    const handlers = relay.accept(socket, { role, token });
    await flush();
    return { socket, handlers, say: (value: unknown) => handlers.message(json(value), false) };
}

async function paired(setupResult = setup(), allow = true) {
    const { relay } = setupResult;
    const host = await dial(relay, "host");
    const viewer = await dial(relay, "viewer");
    host.say({ type: "hello", v: 1, name: "Front desk", os: "windows" });
    viewer.say({ type: "hello", v: 1, name: "Helper" });
    if (allow) host.say({ type: "consent", decision: "allow", mode: "view" });
    await flush();
    return { ...setupResult, host, viewer };
}

describe("support relay admission", () => {
    it("closes a socket whose ticket the web app refuses", async () => {
        const { relay } = setup();
        const { socket } = await dial(relay, "host", "bad");
        // The reason is what an end reads to tell the person why.
        expect(socket.closed).toEqual({
            code: SUPPORT_CLOSE.unauthorized,
            reason: "unauthorized"
        });
    });

    it("refuses an unknown role or no ticket without asking the web app", async () => {
        const { relay, app } = setup();
        expect((await dial(relay, "spy")).socket.closed?.code).toBe(SUPPORT_CLOSE.unauthorized);
        expect((await dial(relay, "host", "")).socket.closed?.code).toBe(
            SUPPORT_CLOSE.unauthorized
        );
        expect(app).not.toHaveBeenCalled();
    });

    it("refuses a ticket admitted for the other role", async () => {
        const { relay } = setup(() => ({ sessionId: SESSION, role: "viewer", userId: HELPER }));
        expect((await dial(relay, "host")).socket.closed?.code).toBe(SUPPORT_CLOSE.unauthorized);
    });

    it("says ready, then pairs both ends once both said hello", async () => {
        const { host, viewer, calls } = await paired(setup(), false);
        expect(host.socket.text[0]).toEqual({ type: "ready", session: SESSION, role: "host" });
        expect(viewer.socket.text[0]).toEqual({ type: "ready", session: SESSION, role: "viewer" });
        expect(host.socket.text[1]).toMatchObject({
            type: "peer",
            state: "joined",
            name: "Helper"
        });
        expect(viewer.socket.text[1]).toMatchObject({
            type: "peer",
            state: "joined",
            name: "Front desk",
            os: "windows"
        });
        expect(calls.filter((call) => call.op === "paired")).toEqual([
            { op: "paired", sessionId: SESSION, hostName: "Front desk" }
        ]);
    });

    it("ends the session on a hello of another version or anything before hello", async () => {
        const { relay } = setup();
        const host = await dial(relay, "host");
        host.say({ type: "ping" });
        expect(host.socket.closed?.code).toBe(SUPPORT_CLOSE.protocol);
        const again = await dial(relay, "host");
        again.say({ type: "hello", v: 2 });
        expect(again.socket.closed?.code).toBe(SUPPORT_CLOSE.protocol);
    });
});

describe("support relay consent", () => {
    it("passes only handshake frames until the host allows", async () => {
        const { host, viewer } = await paired(setup(), false);
        viewer.handlers.message(frame(CHANNELS.handshake), true);
        host.handlers.message(frame(CHANNELS.video), true);
        expect(host.socket.binary).toHaveLength(1);
        expect(viewer.socket.binary).toHaveLength(0);
        host.say({ type: "consent", decision: "allow", mode: "control" });
        await flush();
        expect(viewer.socket.text.at(-1)).toEqual({
            type: "consent",
            decision: "allow",
            mode: "control"
        });
        host.handlers.message(frame(CHANNELS.video), true);
        expect(viewer.socket.binary).toHaveLength(1);
    });

    it("lets only the host decide, and a denial ends the session for both", async () => {
        const setupResult = setup();
        const { host, viewer, calls } = await paired(setupResult, false);
        viewer.say({ type: "consent", decision: "allow", mode: "control" });
        expect(viewer.socket.closed?.code).toBe(SUPPORT_CLOSE.protocol);

        const second = await paired(setup(), false);
        second.host.say({ type: "consent", decision: "deny", mode: "view" });
        await flush();
        expect(second.viewer.socket.text).toContainEqual({
            type: "consent",
            decision: "deny",
            mode: "view"
        });
        expect(second.viewer.socket.closed?.code).toBe(SUPPORT_CLOSE.ended);
        expect(second.host.socket.closed?.code).toBe(SUPPORT_CLOSE.ended);
        expect(second.calls.find((call) => call.op === "ended")).toMatchObject({
            reason: "denied"
        });
        expect(host.socket.closed).not.toBeNull();
        expect(calls.find((call) => call.op === "ended")).toMatchObject({ reason: "protocol" });
    });

    it("asks for Allow again when an end reconnects", async () => {
        const { relay, host, viewer } = await paired();
        const back = await dial(relay, "viewer");
        expect(viewer.socket.closed?.code).toBe(SUPPORT_CLOSE.replaced);
        // The old socket's close does not end the session the new one now holds.
        viewer.handlers.close();
        back.say({ type: "hello", v: 1 });
        host.handlers.message(frame(CHANNELS.video), true);
        expect(back.socket.binary).toHaveLength(0);
        host.say({ type: "consent", decision: "allow", mode: "view" });
        host.handlers.message(frame(CHANNELS.video), true);
        expect(back.socket.binary).toHaveLength(1);
    });
});

describe("support relay limits", () => {
    it("carries frames both ways, counting bytes per direction", async () => {
        const { host, viewer, relay, calls } = await paired();
        host.handlers.message(frame(CHANNELS.video, 100), true);
        viewer.handlers.message(frame(CHANNELS.input, 10), true);
        expect(viewer.socket.binary[0]!.length).toBe(116);
        expect(host.socket.binary[0]!.length).toBe(26);
        host.say({ type: "bye", reason: "stopped" });
        await flush();
        expect(relay.size).toBe(0);
        expect(calls.find((call) => call.op === "ended")).toEqual({
            op: "ended",
            sessionId: SESSION,
            reason: "stopped",
            bytesIn: 116,
            bytesOut: 26
        });
    });

    it("ends the session on a malformed binary frame or an oversized one", async () => {
        const { host, viewer } = await paired();
        const bad = frame(CHANNELS.video);
        bad[1] = 42;
        host.handlers.message(bad, true);
        expect(viewer.socket.closed?.code).toBe(SUPPORT_CLOSE.protocol);
        const second = await paired();
        second.host.handlers.message(Buffer.alloc(SUPPORT_LIMITS.frameBytes + 1, 1), true);
        expect(second.host.socket.closed?.code).toBe(1009);
    });

    it("drops video over the byte budget but ends the session when input floods", async () => {
        const { host, viewer } = await paired();
        const big = frame(
            CHANNELS.video,
            SUPPORT_LIMITS.frameBytes - protocol.SUPPORT_HEADER_BYTES
        );
        let sent = 0;
        while (sent < SUPPORT_LIMITS.burstBytes + big.length) {
            host.handlers.message(big, true);
            sent += big.length;
        }
        expect(viewer.socket.binary.length).toBeLessThan(Math.ceil(sent / big.length));
        expect(viewer.socket.closed).toBeNull();
        const input = frame(
            CHANNELS.input,
            SUPPORT_LIMITS.frameBytes - protocol.SUPPORT_HEADER_BYTES
        );
        for (let index = 0; index < 64 && !viewer.socket.closed; index++)
            viewer.handlers.message(input, true);
        expect(host.socket.closed?.code).toBe(SUPPORT_CLOSE.flood);
    });

    it("drops video to a slow reader, keeps input, and cuts off one that stops reading", async () => {
        const { host, viewer } = await paired();
        viewer.socket.bufferedAmount = SUPPORT_LIMITS.dropAboveBytes + 1;
        host.handlers.message(frame(CHANNELS.video), true);
        host.handlers.message(frame(CHANNELS.control), true);
        expect(viewer.socket.binary.map((bytes) => bytes[1])).toEqual([CHANNELS.control]);
        viewer.socket.bufferedAmount = SUPPORT_LIMITS.bufferedBytes + 1;
        host.handlers.message(frame(CHANNELS.control), true);
        expect(host.socket.closed?.code).toBe(SUPPORT_CLOSE.slow);
    });

    it("ends a socket sending frames faster than its rate", async () => {
        const { host } = await paired();
        for (let index = 0; index <= SUPPORT_LIMITS.burst && !host.socket.closed; index++)
            host.say({ type: "ping" });
        expect(host.socket.closed?.code).toBe(SUPPORT_CLOSE.flood);
    });

    it("caps sessions per node and per account", async () => {
        const { relay } = setup((token, role) => {
            const [, sessionId] = token.split(":");
            return {
                sessionId: sessionId!,
                role,
                userId: token.includes("same") ? HELPER : sessionId!
            };
        });
        const id = (n: number) => `0190a1b2-c3d4-7e5f-8a9b-${String(n).padStart(12, "0")}`;
        for (let n = 0; n < SUPPORT_LIMITS.sessionsPerAccount; n++)
            expect((await dial(relay, "viewer", `same:${id(n)}`)).socket.closed).toBeNull();
        expect((await dial(relay, "viewer", `same:${id(99)}`)).socket.closed).toEqual({
            code: SUPPORT_CLOSE.busy,
            reason: "busy"
        });
        for (let n = 100; relay.size < SUPPORT_LIMITS.sessions; n++)
            await dial(relay, "viewer", `other:${id(n)}`);
        expect((await dial(relay, "viewer", `other:${id(999)}`)).socket.closed?.code).toBe(
            SUPPORT_CLOSE.busy
        );
    });

    it("closes on the hello, pairing and idle deadlines", async () => {
        const one = setup();
        const silent = await dial(one.relay, "host");
        one.advance(SUPPORT_LIMITS.helloMs + 1);
        one.relay.sweep();
        expect(silent.socket.closed?.code).toBe(SUPPORT_CLOSE.protocol);

        const two = setup();
        const alone = await dial(two.relay, "host");
        alone.say({ type: "hello", v: 1 });
        for (let waited = 0; waited <= SUPPORT_LIMITS.pairMs; waited += 60_000) {
            two.advance(60_000);
            alone.say({ type: "ping" });
            two.relay.sweep();
        }
        expect(alone.socket.text).toContainEqual({ type: "bye", reason: "expired" });

        const three = await paired();
        three.advance(SUPPORT_LIMITS.idleMs + 1);
        three.relay.sweep();
        expect(three.host.socket.closed?.code).toBe(SUPPORT_CLOSE.ended);
    });

    it("tells the other end when one leaves, and ends the session if it does not come back", async () => {
        const { relay, host, viewer, calls, advance } = await paired();
        host.handlers.close();
        expect(viewer.socket.text).toContainEqual({ type: "peer", state: "left" });
        expect(viewer.socket.closed).toBeNull();
        expect(relay.holds(SESSION)).toBe(true);
        advance(SUPPORT_LIMITS.rejoinMs + 1);
        relay.sweep();
        expect(viewer.socket.text).toContainEqual({ type: "bye", reason: "peer_left" });
        expect(viewer.socket.closed?.code).toBe(SUPPORT_CLOSE.ended);
        expect(calls.find((call) => call.op === "ended")).toMatchObject({ reason: "peer_left" });
    });

    it("lets an end whose socket closed dial again within the grace, asking for Allow again", async () => {
        const { relay, host, viewer, calls, advance } = await paired();
        viewer.handlers.close();
        advance(SUPPORT_LIMITS.rejoinMs - 1);
        relay.sweep();
        host.handlers.message(frame(CHANNELS.video), true);
        const back = await dial(relay, "viewer");
        back.say({ type: "hello", v: 1, name: "Helper" });
        expect(
            host.socket.text.filter(
                (message) => message.type === "peer" && message.state === "joined"
            )
        ).toHaveLength(2);
        host.handlers.message(frame(CHANNELS.video), true);
        expect(back.socket.binary).toHaveLength(0);
        host.say({ type: "consent", decision: "allow", mode: "view" });
        host.handlers.message(frame(CHANNELS.video), true);
        expect(back.socket.binary).toHaveLength(1);
        advance(SUPPORT_LIMITS.rejoinMs);
        relay.sweep();
        expect(back.socket.closed).toBeNull();
        expect(calls.find((call) => call.op === "ended")).toBeUndefined();
    });

    it("closes sessions the web app says have ended, and an ended account's at once", async () => {
        const setupResult = setup();
        const { relay, host, viewer, standing, calls } = await paired(setupResult);
        await relay.checkStanding();
        expect(calls.find((call) => call.op === "standing")).toEqual({
            op: "standing",
            sessions: [{ sessionId: SESSION, userIds: [HELPED, HELPER] }]
        });
        expect(calls.find((call) => call.op === "alive")).toMatchObject({ sessionId: SESSION });
        standing.push(SESSION);
        await relay.checkStanding();
        expect(host.socket.closed?.code).toBe(SUPPORT_CLOSE.unauthorized);
        expect(viewer.socket.text).toContainEqual({ type: "bye", reason: "revoked" });

        const other = await paired();
        expect(other.relay.endUser(HELPER)).toBe(1);
        expect(other.host.socket.closed?.code).toBe(SUPPORT_CLOSE.unauthorized);
    });

    it("forwards signaling only between paired ends and refuses anything that is not base64", async () => {
        const { host, viewer } = await paired();
        viewer.say({ type: "signal", data: "Y2FuZGlkYXRl" });
        expect(host.socket.text).toContainEqual({ type: "signal", data: "Y2FuZGlkYXRl" });
        viewer.say({ type: "signal", data: "<script>" });
        expect(viewer.socket.closed?.code).toBe(SUPPORT_CLOSE.protocol);
    });
});

describe("support relay and the wire format", () => {
    it("names the same channels and end reasons as the protocol", () => {
        expect(CHANNELS).toEqual(protocol.SUPPORT_CHANNELS);
        expect([...END_REASONS]).toEqual([...protocol.SUPPORT_END_REASONS]);
        expect(SUPPORT_LIMITS.frameBytes).toBe(protocol.SUPPORT_FRAME_BYTES);
    });

    it("carries a real end-to-end session it cannot read", async () => {
        const { host, viewer } = await paired(setup(), false);
        const binding = { session: SESSION, rendezvous: "1234", origin: "https://polaris.example" };
        const helper = await crypto.beginViewerHandshake("56789", binding);
        viewer.handlers.message(Buffer.from(crypto.supportHandshakeFrame(helper.hello, 0)), true);
        const hello = crypto.readSupportHandshakeFrame(host.socket.binary[0]!);
        const helped = await crypto.answerViewerHandshake("56789", binding, hello);
        host.handlers.message(Buffer.from(crypto.supportHandshakeFrame(helped.reply, 0)), true);
        const { confirm, cipher: viewerCipher } = await helper.finish(
            crypto.readSupportHandshakeFrame(viewer.socket.binary[0]!)
        );
        viewer.handlers.message(Buffer.from(crypto.supportHandshakeFrame(confirm, 1)), true);
        const hostCipher = await helped.finish(
            crypto.readSupportHandshakeFrame(host.socket.binary[1]!)
        );

        host.say({ type: "consent", decision: "allow", mode: "view" });
        const secret = new TextEncoder().encode("the screen");
        host.handlers.message(
            Buffer.from(await hostCipher.seal(protocol.SUPPORT_CHANNELS.video, secret)),
            true
        );
        const relayed = viewer.socket.binary[1]!;
        expect(Buffer.from(relayed).includes(Buffer.from(secret))).toBe(false);
        const opened = await viewerCipher.open(relayed);
        expect(new TextDecoder().decode(opened.payload)).toBe("the screen");
    });
});
