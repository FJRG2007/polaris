/**
 * An Incus API stand-in: an HTTPS server that speaks the parts of the Incus
 * REST API Virtual machines uses (sync/async/error envelopes, operations and
 * their wait, trust by client certificate fingerprint, trust tokens). Nothing
 * here is Incus itself; a real server has not been exercised by these tests.
 */

import { createHash } from "node:crypto";
import type { TLSSocket } from "node:tls";
import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:https";
import { createClientIdentity, type ClientIdentity } from "../../../virtual-machines/src/lib/engine/x509";

export interface Seen {
    readonly method: string;
    readonly path: string;
    readonly query: URLSearchParams;
    readonly body: Buffer;
    readonly headers: Record<string, string | string[] | undefined>;
}

export interface StandIn {
    readonly port: number;
    readonly identity: ClientIdentity;
    readonly seen: Seen[];
    readonly trusted: Set<string>;
    token: string;
    failNextOperation: boolean;
    /** The request whose work fails, as `POST /1.0/instances`. */
    failOperationOf: string | null;
    instances: Record<string, unknown>[];
    /** What the machines hold: a path to its text, its names, or where it links to. */
    files: Record<string, string | string[] | { link: string }>;
    /** What the next command answers. */
    command: { code: number; stdout: string; stderr: string };
    /** Each machine's CPU and network counters, over the defaults. */
    counters: Record<string, { cpu: number; bytes: number }>;
    close(): Promise<void>;
}

export const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

export async function startIncusStandIn(): Promise<StandIn> {
    const identity = createClientIdentity("incus-standin");
    const state: Omit<StandIn, "port" | "close"> = {
        identity,
        seen: [],
        trusted: new Set(),
        token: "",
        failNextOperation: false,
        failOperationOf: null,
        instances: [],
        files: {},
        command: { code: 0, stdout: "", stderr: "" },
        counters: {}
    };
    const results = new Map<string, unknown>();
    const outputs = new Map<string, string>();
    const named = (name: string) => state.instances.find((one) => one.name === name);
    let operations = 0;
    const server: Server = createServer({ key: identity.keyPem, cert: identity.certificatePem, requestCert: true, rejectUnauthorized: false }, (req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
            const url = new URL(req.url ?? "/", "https://incus");
            const body = Buffer.concat(chunks);
            state.seen.push({ method: req.method ?? "", path: url.pathname, query: url.searchParams, body, headers: req.headers });
            const peer = (req.socket as TLSSocket).getPeerCertificate();
            const client = peer?.raw ? createHash("sha256").update(peer.raw).digest("hex") : "";
            const trusted = state.trusted.has(client);
            const send = (status: number, payload: unknown) => {
                res.writeHead(status, { "content-type": "application/json" });
                res.end(JSON.stringify(payload));
            };
            const sync = (metadata: unknown = {}) => send(200, { type: "sync", status: "Success", status_code: 200, metadata });
            const error = (code: number, message: string) => send(code, { type: "error", error_code: code, error: message });
            const async = (result?: unknown) => {
                operations += 1;
                const id = `${String(operations).padStart(8, "0")}-aaaa-bbbb-cccc-dddddddddddd`;
                results.set(id, state.failOperationOf === `${req.method} ${url.pathname}` ? "failed" : result);
                send(202, { type: "async", status_code: 100, operation: `/1.0/operations/${id}`, metadata: { id } });
            };
            const key = `${req.method} ${url.pathname}`;
            if (key === "GET /1.0") return sync({ auth: trusted ? "trusted" : "untrusted", environment: { server_version: "6.0" } });
            if (key === "POST /1.0/certificates") {
                const asked = JSON.parse(body.toString() || "{}") as { trust_token?: string };
                if (!state.token || asked.trust_token !== state.token) return error(403, "not authorized");
                state.trusted.add(client);
                return sync();
            }
            if (!trusted) return error(403, "not authorized");
            if (url.pathname.startsWith("/1.0/operations/") && url.pathname.endsWith("/wait")) {
                const failed = state.failNextOperation || results.get(url.pathname.split("/")[3]!) === "failed";
                state.failNextOperation = false;
                return sync(failed ? { status: "Failure", status_code: 400, err: "boom" } : { status: "Success", status_code: 200, err: "", metadata: results.get(url.pathname.split("/")[3]!) });
            }
            if (key === "GET /1.0/instances") return sync(state.instances);
            // Machines a test put in `instances` behave: they stop, pause, are copied and changed.
            const [, , , machineName = "", part = ""] = url.pathname.split("/");
            const machine = url.pathname.startsWith("/1.0/instances/") ? named(machineName) : undefined;
            if (key === "POST /1.0/instances") {
                const asked = JSON.parse(body.toString()) as { name: string; source: { type: string; source?: string } };
                const from = asked.source.type === "copy" ? named(asked.source.source!.split("/")[0]!) : undefined;
                if (from) state.instances.push({ ...from, name: asked.name, status: "Running" });
            } else if (machine && !part && req.method === "GET") return sync(machine);
            else if (machine && !part && req.method === "PATCH") {
                const asked = JSON.parse(body.toString()) as { config?: object; devices?: object };
                machine.config = { ...(machine.config as object), ...asked.config };
                machine.devices = { ...(machine.devices as object), ...asked.devices };
                return async();
            } else if (machine && !part && req.method === "DELETE") {
                if (machine.status !== "Stopped") return error(400, "Instance is running");
                state.instances = state.instances.filter((one) => one !== machine);
                return async();
            } else if (machine && part === "state" && req.method === "PUT") {
                const { action } = JSON.parse(body.toString()) as { action: string };
                if (action === "stop" && machine.status === "Frozen") return error(400, "Instance is frozen");
                machine.status = { stop: "Stopped", freeze: "Frozen" }[action] ?? "Running";
                return async();
            } else if (machine && part === "state" && req.method === "GET") {
                const counters = state.counters[machineName] ?? { cpu: 0, bytes: 0 };
                return sync({ cpu: { usage: counters.cpu * 1e9 }, network: { eth0: { addresses: [], counters: { bytes_received: counters.bytes, bytes_sent: 0 } } } });
            } else if (machine && part === "snapshots" && (req.method === "POST" || req.method === "DELETE")) return async();
            if (part === "exec" && req.method === "POST") {
                const base = `/1.0/instances/${machineName}/logs/exec-output`;
                outputs.set(`${base}/exec_1.stdout`, state.command.stdout);
                outputs.set(`${base}/exec_1.stderr`, state.command.stderr);
                return async({ return: state.command.code, output: { "1": `${base}/exec_1.stdout`, "2": `${base}/exec_1.stderr` } });
            }
            if (outputs.has(url.pathname)) {
                if (req.method === "DELETE") return outputs.delete(url.pathname) && sync();
                res.writeHead(200, { "content-type": "application/octet-stream" });
                return res.end(outputs.get(url.pathname));
            }
            if (part === "files") {
                const path = url.searchParams.get("path") ?? "";
                const held = state.files[path];
                if (req.method === "POST") {
                    state.files[path] = body.toString();
                    return sync();
                }
                if (held === undefined) return error(404, "file not found");
                if (req.method === "DELETE") {
                    delete state.files[path];
                    return sync();
                }
                if (Array.isArray(held)) {
                    res.setHeader("X-Incus-type", "directory");
                    return sync(held);
                }
                res.writeHead(200, { "content-type": "application/octet-stream", "X-Incus-type": typeof held === "string" ? "file" : "symlink" });
                return res.end(typeof held === "string" ? held : held.link);
            }
            if (key === "GET /1.0/storage-pools") return sync(["/1.0/storage-pools/fast", "/1.0/storage-pools/default"]);
            if (key === "GET /1.0/storage-pools/default/volumes/custom")
                return sync([
                    { name: "win11", content_type: "iso", config: { size: "6000000000" } },
                    { name: "data", content_type: "filesystem", config: {} }
                ]);
            if (key === "GET /1.0/instances/web-1/state")
                return sync({
                    status: "Running",
                    cpu: { usage: 5_000_000_000 },
                    memory: { usage: 1024, total: 4096 },
                    disk: { root: { usage: 2048, total: 8192 } },
                    processes: 12,
                    network: {
                        lo: { addresses: [{ address: "127.0.0.1", scope: "local" }] },
                        eth0: { counters: { bytes_received: 700, bytes_sent: 300 }, addresses: [{ address: "10.0.0.5", scope: "global" }, { address: "fe80::1", scope: "link" }] }
                    }
                });
            if (key === "GET /1.0/instances/web-1/snapshots") return sync([{ name: "snap0", created_at: "2026-12-01T00:00:00Z", stateful: false }]);
            if (key === "GET /1.0/instances/web-1/console") {
                if (url.searchParams.get("type") === "vga") {
                    res.writeHead(200, { "content-type": "image/png" });
                    return res.end(PNG);
                }
                res.writeHead(200, { "content-type": "application/octet-stream" });
                return res.end("booting...\nlogin:");
            }
            if (key === "GET /1.0/instances/gone/state") return error(404, "Instance not found");
            if (["POST /1.0/instances", "PUT /1.0/instances/web-1/state", "DELETE /1.0/instances/web-1", "POST /1.0/instances/web-1/snapshots", "PUT /1.0/instances/web-1", "DELETE /1.0/instances/web-1/snapshots/snap0", "POST /1.0/storage-pools/default/volumes/custom"].includes(key))
                return async();
            return error(404, "not found");
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return Object.assign(state, {
        port: (server.address() as AddressInfo).port,
        close: () => new Promise<void>((resolve) => server.close(() => resolve()))
    });
}
