/** A server session's files: only its checkout, and only its bytes. */

import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { Writable } from "node:stream";
import { spawn, spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const lease = vi.hoisted(() => ({ released: 0, client: {} as Record<string, unknown> }));
vi.mock("@/lib/connection-pool", () => ({
    borrowSsh: async () => ({ client: lease.client, release: () => void lease.released++ })
}));
vi.mock("@/lib/host-service", () => ({
    getHostConnectionUnscoped: async () => ({ id: "h" })
}));
vi.mock("@/lib/deploy/ports-ssh", () => ({
    streamExec: async (_client: unknown, command: string) => {
        const ran = spawnSync("sh", ["-c", command], { windowsHide: true });
        if (ran.status !== 0) throw new Error(`exited ${ran.status}`);
        return new Response(ran.stdout).body;
    }
}));
vi.mock("@polaris/ssh", async (actual) => ({
    ...(await actual<object>()),
    execCommand: async (
        _client: unknown,
        command: string,
        options: { input?: string; onStdout?: (chunk: Buffer) => void }
    ) => {
        const ran = spawnSync("sh", ["-c", command], { windowsHide: true, input: options.input });
        options.onStdout?.(ran.stdout);
        return { code: ran.status ?? 1 };
    }
}));

import * as host from "@/lib/agents/session-host-ports";

let root = "";
let work = "";
let scratch = "";

beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "polaris-host-")));
    work = path.join(root, "repo");
    scratch = path.join(root, "scratch");
    for (const dir of [work, scratch, path.join(root, "outside")]) fs.mkdirSync(dir);
    fs.writeFileSync(path.join(work, "a.txt"), "inside\n");
    fs.writeFileSync(path.join(root, "outside", "secret"), "not yours\n");
    fs.symlinkSync(path.join(root, "outside", "secret"), path.join(work, "leak"));
    fs.symlinkSync(path.join(root, "outside"), path.join(work, "door"));
    // A connection that runs what it is given here.
    lease.client.exec = (
        command: string,
        done: (error: Error | undefined, channel: Writable) => void
    ) => {
        const child = spawn("sh", ["-c", command], { windowsHide: true });
        const channel = Object.assign(
            new Writable({
                emitClose: false,
                write: (chunk, _encoding, next) => void child.stdin.write(chunk, next),
                final: (next) => {
                    child.stdin.end();
                    next();
                }
            }),
            { stderr: child.stderr }
        );
        child.stdout.resume();
        child.on("close", (code) => channel.emit("close", code));
        done(undefined, channel);
    };
});

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const read = async (file: string) => {
    const ports = await host.hostPorts("h", { workdir: work, scratch });
    try {
        return await new Response(await ports.readFile("", file)).text();
    } finally {
        await ports.dispose?.();
    }
};

const body = (text: string) => new Response(text).body;

describe("reading a server session's files", () => {
    it("reads inside the checkout and lets go of the connection", async () => {
        const before = lease.released;
        expect(await read(`${work}/a.txt`)).toBe("inside\n");
        expect(lease.released).toBe(before + 1);
    });

    it("refuses a link or a path that leads out", async () => {
        for (const file of [`${work}/leak`, `${work}/door/secret`, `${work}/../outside/secret`])
            await expect(read(file)).rejects.toThrow();
    });

    it("quotes every argument", async () => {
        const ports = await host.hostPorts("h", { workdir: work, scratch });
        const said = await ports.runIn("", ["printf", "%s", "$HOME; `id` 'x'"]);
        expect(said.output).toBe("$HOME; `id` 'x'");
    });
});

describe("writing a server session's files", () => {
    it("puts the bytes where they were asked, folders included", async () => {
        await host.writeHostFile("h", work, "new dir/b.txt", body("hello"), 5);
        expect(fs.readFileSync(path.join(work, "new dir", "b.txt"), "utf8")).toBe("hello");
    });

    it("leaves nothing of an upload cut short", async () => {
        await expect(host.writeHostFile("h", work, "c.txt", body("abc"), 10)).rejects.toThrow();
        expect(fs.readdirSync(work).filter((name) => name.startsWith("c.txt"))).toEqual([]);
    });

    it("never writes through a link that leaves the checkout", async () => {
        await expect(host.writeHostFile("h", work, "door/x/y", body("1"), 1)).rejects.toThrow();
        expect(fs.existsSync(path.join(root, "outside", "x"))).toBe(false);
    });
});
