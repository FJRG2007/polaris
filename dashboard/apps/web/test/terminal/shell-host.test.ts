// @vitest-environment node

/**
 * The shell host over real sockets: a shell opened through it survives its
 * viewer, comes back with its screen, is listed only with the shared key, and
 * the host says it is safe to restart only while it holds none.
 */

import WebSocket from "ws";
import { EventEmitter } from "node:events";
import { createShellHost } from "../../shell-host.mjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSessionRegistry } from "../../terminal-sessions.mjs";

class FakeShell extends EventEmitter {
    written: string[] = [];
    write(data: unknown): void {
        this.written.push(String(data));
    }
}

let close: (() => void) | null = null;
afterEach(() => close?.());

async function start(secret = "shared") {
    const sessions = createSessionRegistry();
    const shells: FakeShell[] = [];
    let resume = "";
    const host = createShellHost({
        sessions,
        secret: () => secret,
        base: "http://web",
        redeem: async (token) =>
            token === "bad" ? null : { userId: "u1", targetId: "h1", mode: "ssh", containerRef: resume },
        openSsh: async () => {
            const stream = new FakeShell();
            shells.push(stream);
            return { stream, resize: () => undefined, close: () => undefined };
        }
    });
    await new Promise<void>((resolve) => host.server.listen(0, "127.0.0.1", resolve));
    const { port } = host.server.address() as { port: number };
    close = () => {
        sessions.endAll();
        host.server.closeAllConnections();
        host.server.close();
    };
    const connect = (token = "t") => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/api/deploy/ws?shell=1`, token);
        const texts: string[] = [];
        let closed = 0;
        ws.on("message", (data) => texts.push(String(data)));
        ws.on("close", (code) => (closed = code));
        return { ws, texts, code: () => closed };
    };
    return { host, shells, connect, port, resumeAs: (id: string) => (resume = id) };
}

describe("shell host", () => {
    it("keeps a shell past its viewer and hands its screen to the next", async () => {
        const { host, shells, connect, resumeAs } = await start();
        expect(host.idle()).toBe(true);
        const first = connect();
        await vi.waitFor(() => expect(first.texts[0]).toContain('"session"'));
        const id = JSON.parse(first.texts[0]!).session.id as string;
        shells[0]!.emit("data", Buffer.from("still running\r\n"));
        first.ws.close();
        await vi.waitFor(() => expect(first.code()).toBeGreaterThan(0));
        expect(host.idle()).toBe(false);

        resumeAs(id);
        const second = connect();
        await vi.waitFor(() => expect(second.texts.join("")).toContain("still running"));
        expect(JSON.parse(second.texts[1]!)).toEqual({ restore: { cols: 80, rows: 24 } });
        expect(shells).toHaveLength(1);
    });

    it("refuses a ticket it cannot redeem", async () => {
        const { connect, shells } = await start();
        const viewer = connect("bad");
        await vi.waitFor(() => expect(viewer.code()).toBe(4001));
        expect(shells).toHaveLength(0);
    });

    it("lists sessions only with the shared key, and is unhealthy without one", async () => {
        const { port } = await start();
        const url = `http://127.0.0.1:${port}/internal/terminal-sessions?userId=u1&hostId=h1`;
        expect((await fetch(url, { headers: { "x-internal-key": "other" } })).status).toBe(403);
        expect((await fetch(url, { headers: { "x-internal-key": "shared" } })).status).toBe(200);
        expect((await fetch(`http://127.0.0.1:${port}/healthz`)).status).toBe(200);
        close?.();
        const bare = await start("");
        expect((await fetch(`http://127.0.0.1:${bare.port}/healthz`)).status).toBe(503);
    });
});
