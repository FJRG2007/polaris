/**
 * The remote desktop gateway as a service of its own, so an RDP or VNC session
 * stays open while Update recreates the web container.
 *
 * One process listens (the supervisor) and hands every connection to the
 * newest worker it started. A newer worker - the bundle the dashboard copies
 * onto the shared volume after an update, or a SIGHUP - takes the new
 * connections while the older ones keep the sessions they already hold, until
 * those end or the drain limit retires them.
 *
 * The worker holds no secret of its own: it reads the key the dashboard
 * writes on the shared volume, spends tickets there so a ticket replayed
 * against another process is still refused, and reports back to the dashboard
 * over the compose network, retrying while it restarts.
 */

import { WebSocketServer } from "ws";
import { createServer } from "node:http";
import { fork } from "node:child_process";
import { dirname, resolve } from "node:path";
import * as drain from "./desktop-drain.mjs";
import * as handoff from "./desktop-handoff.mjs";
import { existsSync, readFileSync, statSync } from "node:fs";
import {
    DESKTOP_RDP_PATH,
    DESKTOP_VNC_PATH,
    gatewayDir,
    probeRequest,
    sharedTicketKey,
    desktopCallbacks,
    createDesktopGateway,
    createVolumeSpentSet
} from "./desktop-gateway.mjs";
import { ACCOUNT_ENDED, positiveInt, safeEqual, readBody, endedAccounts } from "./terminal-sessions.mjs";

const dir = gatewayDir();
const self = process.argv[1];

if (drain.gatewayRole() === "worker") runWorker();
else runSupervisor();

/** The key the dashboard writes on the volume, or "" until it has. */
function volumeSecret() {
    try {
        return readFileSync(`${dir}/secret`, "utf8").trim();
    } catch {
        return "";
    }
}

function runSupervisor() {
    const port = positiveInt(process.env.POLARIS_DESKTOP_GATEWAY_PORT, 3002);
    const limitMs = drain.drainLimitMs(process.env.POLARIS_DESKTOP_DRAIN_MINUTES);
    /** @type {{ id: number, startedAt: number, readyAt: number|null, sessions: number }[]} */
    const records = [];
    const children = new Map();
    let nextId = 1;
    let stopping = false;

    const bundleStamp = () => {
        try {
            const stat = statSync(`${dir}/desktop-gateway-service.bundle.cjs`);
            return `${stat.mtimeMs}:${stat.size}`;
        } catch {
            return "";
        }
    };
    let stamp = bundleStamp();

    function start() {
        const id = nextId++;
        const script = drain.workerScript(dir, existsSync, self);
        const child = fork(script, [], {
            env: {
                ...process.env,
                POLARIS_DESKTOP_ROLE: "worker",
                // A bundle on the volume finds the image's ssh2 and ws here.
                NODE_PATH: process.env.NODE_PATH || resolve(dirname(self), "../../node_modules")
            },
            serialization: "advanced"
        });
        records.push({ id, startedAt: Date.now(), readyAt: null, sessions: 0 });
        children.set(id, child);
        child.on("message", (msg) => drain.applyWorkerMessage(records, id, msg, Date.now()));
        child.on("exit", (code, signal) => {
            children.delete(id);
            const at = records.findIndex((w) => w.id === id);
            const wasCurrent = drain.currentWorker(records) === id;
            if (at >= 0) records.splice(at, 1);
            if (stopping) return;
            console.error(`polaris desktop gateway: worker ${id} exited (${signal ?? code})`);
            // Nothing left to take new connections: start another, after a pause
            // so a worker that cannot start does not spin.
            if (wasCurrent && !records.some((w) => w.readyAt === null)) setTimeout(start, 1_000).unref();
        });
        return id;
    }

    handoff
        .createHandoffServer(() => children.get(drain.currentWorker(records)) ?? null)
        .listen(port, () => console.log(`polaris desktop gateway: listening on ${port}`));
    start();

    process.on("SIGHUP", () => void start());
    setInterval(() => {
        const now = bundleStamp();
        if (now === stamp) return;
        stamp = now;
        if (now) start();
    }, 15_000).unref();
    setInterval(() => {
        for (const id of drain.workersToRetire(records, Date.now(), limitMs)) children.get(id)?.kill("SIGTERM");
    }, 30_000).unref();

    for (const signal of ["SIGTERM", "SIGINT"]) {
        process.on(signal, () => {
            stopping = true;
            for (const child of children.values()) child.kill(signal);
            setTimeout(() => process.exit(0), 1_000).unref();
        });
    }
}

function runWorker() {
    const tell = (msg) => {
        if (process.connected) process.send(msg);
    };
    const live = new Map();
    const desktops = createDesktopGateway({
        key: sharedTicketKey(`${dir}/secret`),
        live,
        spent: createVolumeSpentSet(dir),
        ...desktopCallbacks({
            base: process.env.POLARIS_DESKTOP_CALLBACK_URL || "http://web:3000",
            internalKey: volumeSecret
        })
    });

    async function probe(req) {
        let input = null;
        try {
            input = probeRequest(JSON.parse(await readBody(req, 32 * 1024)));
        } catch {
            input = null;
        }
        if (!input) return { status: 400, body: { error: "invalid body" } };
        return { status: 200, body: await desktops.probe(input) };
    }

    const send = (res, status, body) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
    };

    const server = createServer((req, res) => {
        const path = new URL(req.url ?? "/", "http://gateway").pathname;
        // Ready only once the dashboard has written the key: until then the
        // edge keeps sending sessions to the dashboard's own gateway.
        if (path === "/healthz") return send(res, volumeSecret() ? 200 : 503, { ok: Boolean(volumeSecret()) });
        if (path === "/desktop/probe" && req.method === "POST") {
            const secret = volumeSecret();
            if (!secret || !safeEqual(String(req.headers["x-internal-key"] ?? ""), secret)) {
                return send(res, 403, { error: "forbidden" });
            }
            return void probe(req)
                .then(({ status, body }) => send(res, status, body))
                .catch(() => send(res, 500, { error: "probe failed" }));
        }
        send(res, 404, { error: "not found" });
    });

    const desktopWss = new WebSocketServer({
        noServer: true,
        maxPayload: 4 * 1024 * 1024,
        handleProtocols: (protocols) => [...protocols][0] ?? false
    });
    server.on("upgrade", (req, socket, head) => {
        const path = new URL(req.url ?? "/", "http://gateway").pathname;
        if (path !== DESKTOP_RDP_PATH && path !== DESKTOP_VNC_PATH) return void socket.destroy();
        desktopWss.handleUpgrade(req, socket, head, (ws) => desktopWss.emit("connection", ws, req));
    });
    desktopWss.on("connection", (ws, req) => {
        ws.on("error", (err) => console.error(`polaris desktop gateway: socket error - ${err?.message ?? err}`));
        const path = new URL(req.url ?? "/", "http://gateway").pathname;
        if (path === DESKTOP_VNC_PATH) void desktops.acceptVnc(ws, req);
        else desktops.acceptRdp(ws);
    });

    handoff.acceptHandoffs((sock) => server.emit("connection", sock));

    setInterval(() => void checkStanding(), 60_000).unref();
    async function checkStanding() {
        tell({ type: "sessions", count: live.size });
        const userIds = [...new Set(live.values())];
        const internalKey = volumeSecret();
        if (!userIds.length || !internalKey) return;
        const base = process.env.POLARIS_DESKTOP_CALLBACK_URL || "http://web:3000";
        const ended = new Set(await endedAccounts({ base, internalKey, userIds }));
        for (const [ws, owner] of live) {
            if (!ended.has(owner)) continue;
            live.delete(ws);
            ws.close(ACCOUNT_ENDED, "account ended");
        }
        tell({ type: "sessions", count: live.size });
    }

    for (const signal of ["SIGTERM", "SIGINT"]) {
        process.on(signal, () => {
            for (const ws of live.keys()) ws.close(1001, "session ended");
            setTimeout(() => process.exit(0), 500).unref();
        });
    }
    tell({ type: "ready" });
}
