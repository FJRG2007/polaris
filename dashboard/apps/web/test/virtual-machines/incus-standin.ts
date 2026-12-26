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
    instances: Record<string, unknown>[];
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
        instances: []
    };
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
            const async = () => {
                operations += 1;
                const id = `0000000${operations}-aaaa-bbbb-cccc-dddddddddddd`;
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
                const failed = state.failNextOperation;
                state.failNextOperation = false;
                return sync(failed ? { status: "Failure", status_code: 400, err: "boom" } : { status: "Success", status_code: 200, err: "" });
            }
            if (key === "GET /1.0/instances") return sync(state.instances);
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
                        eth0: { addresses: [{ address: "10.0.0.5", scope: "global" }, { address: "fe80::1", scope: "link" }] }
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
