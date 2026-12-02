/**
 * No call to the host daemon waits forever (BUG-0173).
 *
 * Against a real local socket that misbehaves the ways a daemon under load does:
 * it never answers, it hangs up halfway through an answer, or it hangs up before
 * an exec is attached. Each used to leave the call pending for the life of the
 * process - and a game server's console turn with it, and every scheduled pass
 * that sent that server a command.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostdClient } from "@polaris/hostd-client";

// The client reads its defaults from the environment; every one is passed here.
vi.mock("@polaris/config", async (original) => ({
    ...(await original<typeof import("@polaris/config")>()),
    loadEnv: () => ({})
}));
import { mkdtempSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";

const tokenFile = join(mkdtempSync(join(tmpdir(), "hostd-hangs-")), "token");
writeFileSync(tokenFile, "test-token\n");

let server: Server | null = null;
const sockets = new Set<Socket>();

/** A daemon that does `behave` with every connection it gets. */
async function daemon(behave: (socket: Socket) => void): Promise<HostdClient> {
    server = createServer((socket) => {
        sockets.add(socket);
        socket.on("error", () => undefined);
        behave(socket);
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return new HostdClient({ tcpUrl: `http://127.0.0.1:${port}`, tokenFile });
}

afterEach(async () => {
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = null;
});

describe("a command run in a container", () => {
    it("ends when the pass it belongs to is aborted", async () => {
        const client = await daemon(() => undefined);
        const controller = new AbortController();
        const run = client.execRun("game", ["rcon-cli", "list"], { signal: controller.signal });
        setTimeout(() => controller.abort(new Error("the pass ran past 5s")), 50);
        await expect(run).rejects.toThrow();
    });

    it("ends when nothing moves for its idle time", async () => {
        const client = await daemon(() => undefined);
        await expect(client.execRun("game", ["true"], { idleMs: 100 })).rejects.toThrow(
            "did not answer in time"
        );
    });

    it("ends when the daemon hangs up halfway through its answer", async () => {
        const client = await daemon((socket) => {
            socket.once("data", () => {
                socket.write("HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\n{\"code\":0");
                setTimeout(() => socket.destroy(), 20);
            });
        });
        await expect(client.execRun("game", ["true"])).rejects.toThrow();
    });

    it("still answers as before when the daemon does", async () => {
        const client = await daemon((socket) => {
            socket.once("data", () => {
                const body = JSON.stringify({ code: 0, output: "There are 0 players online" });
                socket.end(`HTTP/1.1 200 OK\r\ncontent-length: ${body.length}\r\n\r\n${body}`);
            });
        });
        await expect(client.execRun("game", ["rcon-cli", "list"])).resolves.toEqual({
            code: 0,
            output: "There are 0 players online"
        });
    });
});

describe("attaching an interactive exec", () => {
    it("fails when the daemon hangs up before answering", async () => {
        const client = await daemon((socket) => {
            socket.once("data", () => socket.end());
        });
        await expect(client.execStart("abc")).rejects.toThrow("closed the exec before it started");
    });

    it("fails when the daemon never answers", async () => {
        const client = await daemon(() => undefined);
        await expect(client.execStart("abc", { idleMs: 100 })).rejects.toThrow(
            "did not start the exec in time"
        );
    });

    it("fails when the pass is aborted while it waits", async () => {
        const client = await daemon(() => undefined);
        const controller = new AbortController();
        const attach = client.execStart("abc", { signal: controller.signal });
        setTimeout(() => controller.abort(new Error("the pass ran past 5s")), 50);
        await expect(attach).rejects.toThrow("the pass ran past 5s");
    });

    it("hands back the stream once the daemon answers, and leaves it open", async () => {
        const client = await daemon((socket) => {
            socket.once("data", () => {
                socket.write("HTTP/1.1 101 Switching Protocols\r\n\r\n");
                // The console's prompt, later than the attach time.
                setTimeout(() => socket.write("> "), 200);
            });
        });
        const stream = await client.execStart("abc", { idleMs: 100 });
        const first = await new Promise<string>((resolve) =>
            stream.once("data", (chunk) => resolve(String(chunk)))
        );
        expect(first).toBe("> ");
        // Past the attach time: an established console is not timed out.
        expect(stream.destroyed).toBe(false);
        stream.destroy();
    });
});
