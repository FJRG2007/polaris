/**
 * Control of a shared screen from a call: the code reaches only the person who
 * asked, for that ask in that call; and the two ends of the session agree on
 * keys over a stand-in relay, so input sealed by the asker opens on the sharer
 * and nothing else gets through. Fixture values only.
 */

import { describe, expect, it } from "vitest";
import {
    controlKeyPair,
    controlRequestId,
    offersControl,
    openControlCode,
    readControlMessage,
    sealControlCode,
    wheelNotches
} from "@/lib/chat/call-control";
import { startControlSession, type SupportSocket } from "@/lib/chat/call-control-session";

const code = { rendezvous: "1234", secret: "56789" };
const binding = {
    room: "room-fixture",
    sharer: "seat-sharer",
    asker: "seat-asker",
    id: "request-fixture-1"
};

describe("handing the code over in the call", () => {
    it("opens for the asker of that request only", async () => {
        const asker = await controlKeyPair();
        const sharer = await controlKeyPair();
        const grant = await sealControlCode(code, sharer, asker.pub, binding);
        expect(readControlMessage(grant)).toEqual(grant);
        expect(grant.sealed).not.toContain("56789");
        expect(await openControlCode(grant, asker.pair, binding)).toEqual(code);

        const stranger = await controlKeyPair();
        expect(await openControlCode(grant, stranger.pair, binding)).toBeNull();
        expect(
            await openControlCode(grant, asker.pair, { ...binding, room: "another-room" })
        ).toBeNull();
        expect(
            await openControlCode(grant, asker.pair, { ...binding, asker: "seat-other" })
        ).toBeNull();
        expect(
            await openControlCode({ ...grant, id: "request-fixture-2" }, asker.pair, binding)
        ).toBeNull();
        const flipped = grant.sealed.startsWith("A")
            ? `B${grant.sealed.slice(1)}`
            : `A${grant.sealed.slice(1)}`;
        expect(
            await openControlCode({ ...grant, sealed: flipped }, asker.pair, binding)
        ).toBeNull();
    });

    it("reads only well-formed messages and offers", () => {
        expect(
            readControlMessage({ kind: "control-ask", id: controlRequestId(), pub: "AAAA" })
        ).not.toBeNull();
        expect(readControlMessage({ kind: "control-ask", id: "x", pub: "AAAA" })).toBeNull();
        expect(
            readControlMessage({
                kind: "control-grant",
                id: "request-fixture-1",
                pub: "A",
                iv: "A"
            })
        ).toBeNull();
        expect(readControlMessage({ kind: "control-take", id: "request-fixture-1" })).toBeNull();
        expect(offersControl({ "polaris.control": "1" })).toBe(true);
        expect(offersControl({ "polaris.control": "" })).toBe(false);
        expect(offersControl(undefined)).toBe(false);
    });

    it("counts wheel movement in notches", () => {
        expect(wheelNotches(120, 0)).toBe(1);
        expect(wheelNotches(-360, 0)).toBe(-3);
        expect(wheelNotches(3, 1)).toBe(1);
        expect(wheelNotches(0, 0)).toBe(0);
        expect(wheelNotches(1e9, 0)).toBe(20);
    });
});

/** A relay as the sidecar behaves for one session: ready, peer, consent, then frames passed along. */
function relay() {
    const sockets: { host?: FakeSocket; viewer?: FakeSocket } = {};
    let allowed = false;
    const greeted = new Set<string>();
    const passed: Uint8Array[] = [];
    class FakeSocket implements SupportSocket {
        binaryType = "blob";
        onopen: (() => void) | null = null;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onclose: (() => void) | null = null;
        constructor(readonly role: "host" | "viewer") {
            sockets[role] = this;
            queueMicrotask(() => this.onopen?.());
        }
        deliver(data: unknown) {
            queueMicrotask(() => this.onmessage?.({ data }));
        }
        send(data: string | Uint8Array) {
            const peer = sockets[this.role === "host" ? "viewer" : "host"];
            if (typeof data === "string") {
                const message = JSON.parse(data);
                if (message.type === "hello") {
                    greeted.add(this.role);
                    this.deliver(
                        JSON.stringify({
                            type: "ready",
                            session: "0b9f4f3e-6a51-4c63-9a0e-2a1b7c0d9e11",
                            role: this.role
                        })
                    );
                    if (greeted.size === 2) {
                        sockets.host!.deliver(JSON.stringify({ type: "peer", state: "joined" }));
                        sockets.viewer!.deliver(JSON.stringify({ type: "peer", state: "joined" }));
                    }
                } else if (message.type === "consent" && this.role === "host") {
                    allowed = message.decision === "allow";
                    peer?.deliver(JSON.stringify(message));
                }
                return;
            }
            // Before Allow only handshake frames (channel 0, byte 1 of the header) cross.
            if (!allowed && data[1] !== 0) return;
            passed.push(data);
            const copy = data.slice();
            peer?.deliver(copy.buffer);
        }
        close() {
            this.onclose?.();
        }
    }
    return {
        open: (url: string) => new FakeSocket(url.includes("role=host") ? "host" : "viewer"),
        passed
    };
}

describe("the session that carries the input", () => {
    it("agrees on keys over the relay and delivers sealed input to the sharer only", async () => {
        const wire = relay();
        const heard: unknown[] = [];
        const ended: string[] = [];
        let ready!: () => void;
        const up = new Promise<void>((resolve) => (ready = resolve));
        const base = {
            code,
            origin: "https://polaris.example",
            open: wire.open,
            onEnd: (why: string) => ended.push(why)
        };
        startControlSession({
            ...base,
            role: "host",
            ticket: { token: "t1", path: "/api/deploy/ws/support?role=host" },
            onInput: (events) => heard.push(...events)
        });
        const viewer = startControlSession({
            ...base,
            role: "viewer",
            ticket: { token: "t2", path: "/api/deploy/ws/support?role=viewer" },
            onReady: () => ready()
        });
        await up;
        viewer.send([
            { t: "move", x: 0.25, y: 0.75 },
            { t: "key", code: "KeyA", down: true }
        ]);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(heard).toEqual([
            { t: "move", x: 0.25, y: 0.75 },
            { t: "key", code: "KeyA", down: true }
        ]);
        const input = wire.passed.filter((frame) => frame[1] === 3);
        expect(input).toHaveLength(1);
        expect(new TextDecoder().decode(input[0])).not.toContain("KeyA");
        expect(ended).toEqual([]);
    });

    it("never opens a session with the wrong secret digits", async () => {
        const wire = relay();
        const ended: string[] = [];
        let readied = false;
        const base = {
            origin: "https://polaris.example",
            open: wire.open,
            onEnd: (why: string) => ended.push(why)
        };
        startControlSession({
            ...base,
            code,
            role: "host",
            ticket: { token: "t1", path: "/s?role=host" }
        });
        startControlSession({
            ...base,
            code: { ...code, secret: "00000" },
            role: "viewer",
            ticket: { token: "t2", path: "/s?role=viewer" },
            onReady: () => (readied = true)
        });
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(readied).toBe(false);
        expect(ended).toContain("failed");
    });
});
