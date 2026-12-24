/**
 * The remote desktop gateway's supervisor handoff (desktop-handoff.mjs) and
 * drain policy (desktop-drain.mjs), against real local sockets and real
 * worker processes: the supervisor accepts paused and passes the socket on
 * before a byte is read, so the TLS handshake happens in the worker; a newer
 * worker takes new connections while the older one keeps the ones it has.
 */

import net from "node:net";
import tls from "node:tls";
import { join } from "node:path";
import * as drain from "../../desktop-drain.mjs";
import * as handoff from "../../desktop-handoff.mjs";
import { afterEach, describe, expect, it } from "vitest";
import { fork, type ChildProcess } from "node:child_process";

const WORKER = join(import.meta.dirname, "fixtures", "handoff-worker.mjs");

const cleanup: Array<() => void> = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

function startWorker(name: string): Promise<ChildProcess> {
    const child = fork(WORKER, [], { env: { ...process.env, WORKER_NAME: name }, stdio: ["ignore", "ignore", "inherit", "ipc"] });
    cleanup.push(() => child.kill());
    return new Promise((ready, fail) => {
        child.once("message", (msg) => (msg === "ready" ? ready(child) : fail(new Error(String(msg)))));
        child.once("exit", (code) => fail(new Error(`worker exited with ${code}`)));
    });
}

async function listen(server: net.Server): Promise<number> {
    cleanup.push(() => server.close());
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return (server.address() as net.AddressInfo).port;
}

function open(port: number): Promise<tls.TLSSocket> {
    return new Promise((done, fail) => {
        const sock = tls.connect({ host: "127.0.0.1", port, rejectUnauthorized: false }, () => done(sock));
        sock.once("error", fail);
        cleanup.push(() => sock.destroy());
    });
}

function ask(sock: tls.TLSSocket, line: string): Promise<string> {
    return new Promise((done) => {
        sock.once("data", (chunk) => done(String(chunk)));
        sock.write(line);
    });
}

describe("drain policy", () => {
    const at = (id: string, startedAt: number, readyAt: number | null, sessions = 0) => ({ id, startedAt, readyAt, sessions });

    it("has a default in code, and falls back to it on a bad value", () => {
        expect(drain.drainLimitMs(undefined)).toBe(8 * 60 * 60_000);
        expect(drain.drainLimitMs("")).toBe(8 * 60 * 60_000);
        expect(drain.drainLimitMs("-5")).toBe(8 * 60 * 60_000);
        expect(drain.drainLimitMs("30")).toBe(30 * 60_000);
    });

    it("sends new connections to the newest ready worker, never one still starting", () => {
        expect(drain.currentWorker([])).toBeNull();
        expect(drain.currentWorker([at("a", 1, null)])).toBeNull();
        expect(drain.currentWorker([at("a", 1, 2), at("b", 5, null)])).toBe("a");
        expect(drain.currentWorker([at("a", 1, 2), at("b", 5, 6)])).toBe("b");
        expect(drain.currentWorker([at("b", 5, 6), at("a", 1, 2)])).toBe("b");
    });

    it("retires a superseded worker once it is empty or past the limit, never the current one", () => {
        const limit = 1_000;
        expect(drain.workersToRetire([at("a", 1, 2, 0)], 10_000, limit)).toEqual([]);
        // b is still starting: a keeps serving and is not draining yet
        expect(drain.workersToRetire([at("a", 1, 2, 0), at("b", 5, null)], 10_000, limit)).toEqual([]);
        expect(drain.workersToRetire([at("a", 1, 2, 3), at("b", 5, 100)], 500, limit)).toEqual([]);
        expect(drain.workersToRetire([at("a", 1, 2, 0), at("b", 5, 100)], 500, limit)).toEqual(["a"]);
        expect(drain.workersToRetire([at("a", 1, 2, 3), at("b", 5, 100)], 1_100, limit)).toEqual(["a"]);
        expect(drain.supersededAt(at("a", 1, 2), [at("a", 1, 2), at("b", 5, 300), at("c", 7, 200)])).toBe(200);
    });

    it("tells a worker from its supervisor by the role it was forked with", () => {
        expect(drain.gatewayRole({})).toBe("supervisor");
        expect(drain.gatewayRole({ POLARIS_DESKTOP_ROLE: "worker" })).toBe("worker");
        expect(drain.gatewayRole({ POLARIS_DESKTOP_ROLE: "other" })).toBe("supervisor");
    });

    it("starts a worker from the bundle on the volume when the dashboard copied one there", () => {
        const shipped = "/v/desktop-gateway-service.bundle.cjs";
        expect(drain.workerScript("/v", (p) => p === shipped, "/app/self.cjs")).toBe(shipped);
        expect(drain.workerScript("/v", () => false, "/app/self.cjs")).toBe("/app/self.cjs");
    });

    it("applies a worker's ready and session count, ignoring anything else", () => {
        const workers = [at("a", 1, null)];
        drain.applyWorkerMessage(workers, "a", { type: "ready" }, 10);
        drain.applyWorkerMessage(workers, "a", { type: "ready" }, 20);
        expect(workers[0].readyAt).toBe(10);
        drain.applyWorkerMessage(workers, "a", { type: "sessions", count: 4 }, 30);
        drain.applyWorkerMessage(workers, "a", { type: "sessions", count: -1 }, 30);
        drain.applyWorkerMessage(workers, "a", { type: "sessions", count: 1.5 }, 30);
        drain.applyWorkerMessage(workers, "a", "ready", 30);
        drain.applyWorkerMessage(workers, "zzz", { type: "sessions", count: 9 }, 30);
        expect(workers[0].sessions).toBe(4);
    });
});

describe("supervisor handoff", () => {
    it("passes the socket before any TLS, so the handshake and the session run in the worker", async () => {
        const worker = await startWorker("one");
        const port = await listen(handoff.createHandoffServer(() => worker));
        const sock = await open(port);
        expect(await ask(sock, "hello")).toBe("one:hello");
    });

    it("closes a connection when there is no worker to take it", async () => {
        const port = await listen(handoff.createHandoffServer(() => null));
        await expect(open(port)).rejects.toThrow();
    });

    it("moves new connections to a newer worker while the old one keeps its own, then retires it", async () => {
        const workers = new Map<string, { child: ChildProcess; startedAt: number; readyAt: number | null; sessions: number }>();
        const records = () => [...workers].map(([id, w]) => ({ id, startedAt: w.startedAt, readyAt: w.readyAt, sessions: w.sessions }));
        const port = await listen(
            handoff.createHandoffServer(() => {
                const id = drain.currentWorker(records());
                if (!id) return null;
                workers.get(id)!.sessions++;
                return workers.get(id)!.child;
            })
        );

        workers.set("old", { child: await startWorker("old"), startedAt: 1, readyAt: 2, sessions: 0 });
        const first = await open(port);
        expect(await ask(first, "a")).toBe("old:a");

        workers.set("new", { child: await startWorker("new"), startedAt: 3, readyAt: 4, sessions: 0 });
        const second = await open(port);
        expect(await ask(second, "b")).toBe("new:b");
        // the session that started on the old worker is still served by it
        expect(await ask(first, "c")).toBe("old:c");
        expect(drain.workersToRetire(records(), 5, drain.drainLimitMs(undefined))).toEqual([]);

        first.destroy();
        workers.get("old")!.sessions = 0;
        expect(drain.workersToRetire(records(), 5, drain.drainLimitMs(undefined))).toEqual(["old"]);
        workers.get("old")!.child.kill();
        workers.delete("old");
        expect(await ask(second, "d")).toBe("new:d");
    });
});
