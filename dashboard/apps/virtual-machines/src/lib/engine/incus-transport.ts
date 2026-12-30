/**
 * One HTTPS request to an Incus server, with Polaris's client certificate and
 * the server's certificate pinned by fingerprint.
 *
 * The TLS session is set up and its peer checked before a byte of the request
 * is written: an answer from any other certificate ends the connection with
 * `pinMismatch` and nothing sent. Incus's certificates are self-signed, so the
 * pin, not a CA, is what proves the server - the way the Incus CLI keeps a
 * remote's certificate after `incus remote add`.
 *
 * The socket under TLS is whatever `connect` opens: a TCP connection to the
 * server's address, or a channel through an enrolled server's SSH session to
 * the Incus listening on its loopback, so its API never faces a network.
 *
 * Server-only.
 */

import { EngineError } from "./types";
import { createHash } from "node:crypto";
import type { Duplex, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { Agent, request as httpRequest, type IncomingMessage } from "node:http";

export interface TransportIdentity {
    readonly certificatePem: string;
    readonly keyPem: string;
    /** The server certificate's SHA-256, lowercase hex; null only while it is first read. */
    readonly serverFingerprint: string | null;
}

export interface IncusReply {
    readonly status: number;
    readonly body: Buffer;
    readonly contentType: string;
    /** `X-Incus-type`: whether a path read in a machine is a file or a directory. */
    readonly incusType: string;
}

/** The longest an answer may be: a screen PNG or a console log, never more. */
const MAX_REPLY = 16 * 1024 * 1024;
const CONNECT_TIMEOUT_MS = 15_000;
/** A download that says nothing for this long has stopped. */
const SILENT_MS = 5 * 60_000;

export type Connect = () => Promise<Duplex>;

/** A TLS session over `connect`, its peer checked against the pin. */
export async function openTls(connect: Connect, identity: TransportIdentity): Promise<{ socket: TLSSocket; fingerprint: string }> {
    const raw = await connect().catch((caught: unknown) => {
        throw new EngineError("unreachable", caught instanceof Error ? caught.message : "connect failed");
    });
    return new Promise((resolve, reject) => {
        const socket = tlsConnect({
            socket: raw,
            cert: identity.certificatePem,
            key: identity.keyPem,
            // Self-signed: proven by the fingerprint check below instead.
            rejectUnauthorized: false,
            minVersion: "TLSv1.2"
        });
        const timer = setTimeout(() => {
            socket.destroy();
            reject(new EngineError("timeout", "tls handshake"));
        }, CONNECT_TIMEOUT_MS);
        socket.once("error", (error) => {
            clearTimeout(timer);
            reject(new EngineError("unreachable", error.message));
        });
        socket.once("secureConnect", () => {
            clearTimeout(timer);
            const peer = socket.getPeerCertificate();
            const fingerprint = peer?.raw ? createHash("sha256").update(peer.raw).digest("hex") : "";
            if (!fingerprint || (identity.serverFingerprint !== null && fingerprint !== identity.serverFingerprint)) {
                socket.destroy();
                reject(new EngineError("pinMismatch"));
                return;
            }
            resolve({ socket, fingerprint });
        });
    });
}

/**
 * Read a file of any size into `to`, which is ended with it. Rejects unless every
 * byte the server announced arrived; `to` then holds part of it and is worth nothing.
 */
export async function incusDownload(connect: Connect, identity: TransportIdentity, path: string, to: Writable): Promise<number> {
    const { socket } = await openTls(connect, identity);
    const agent = new Agent({ keepAlive: false });
    agent.createConnection = () => socket;
    try {
        const response = await new Promise<IncomingMessage>((resolve, reject) => {
            const req = httpRequest({ method: "GET", path, headers: { host: "incus", "user-agent": "polaris" }, agent });
            req.setTimeout(SILENT_MS, () => req.destroy(new EngineError("timeout", path)));
            req.on("error", (error) => reject(error instanceof EngineError ? error : new EngineError("unreachable", error.message)));
            req.once("response", resolve);
            req.end();
        });
        if (response.statusCode !== 200) {
            response.resume();
            throw new EngineError(response.statusCode === 404 ? "notFound" : "refused", `download ${response.statusCode}`);
        }
        let size = 0;
        response.on("data", (chunk: Buffer) => (size += chunk.length));
        await pipeline(response, to).catch((caught: unknown) => {
            throw caught instanceof EngineError ? caught : new EngineError("unreachable", caught instanceof Error ? caught.message : "download cut");
        });
        const announced = Number(response.headers["content-length"] ?? size);
        if (!response.complete || size !== announced) throw new EngineError("unreachable", `download cut at ${size}`);
        return size;
    } finally {
        socket.destroy();
    }
}

/** One request; the body is JSON, a buffer, or a stream of chunks (an ISO). */
export async function incusRequest(
    connect: Connect,
    identity: TransportIdentity,
    method: string,
    path: string,
    body?: { readonly json: unknown } | { readonly stream: AsyncIterable<Uint8Array>; readonly headers: Record<string, string>; readonly size: number | null },
    timeoutMs = 60_000
): Promise<IncusReply> {
    const { socket } = await openTls(connect, identity);
    return new Promise<IncusReply>((resolve, reject) => {
        const headers: Record<string, string> = { host: "incus", "user-agent": "polaris" };
        let payload: Buffer | null = null;
        if (body && "json" in body) {
            payload = Buffer.from(JSON.stringify(body.json));
            headers["content-type"] = "application/json";
            headers["content-length"] = String(payload.length);
        } else if (body) {
            Object.assign(headers, body.headers, { "content-type": "application/octet-stream" });
            if (body.size !== null) headers["content-length"] = String(body.size);
        }
        // One agent per request, whose only connection is the checked TLS session.
        const agent = new Agent({ keepAlive: false });
        agent.createConnection = () => socket;
        const req = httpRequest({ method, path, headers, agent });
        const timer = setTimeout(() => req.destroy(new EngineError("timeout", path)), timeoutMs);
        req.once("error", (error) => {
            clearTimeout(timer);
            reject(error instanceof EngineError ? error : new EngineError("unreachable", error.message));
        });
        req.once("response", (response: IncomingMessage) => {
            const parts: Buffer[] = [];
            let size = 0;
            response.on("data", (chunk: Buffer) => {
                size += chunk.length;
                if (size > MAX_REPLY) {
                    req.destroy(new EngineError("refused", "reply too large"));
                    return;
                }
                parts.push(chunk);
            });
            response.once("end", () => {
                clearTimeout(timer);
                socket.end();
                resolve({
                    status: response.statusCode ?? 0,
                    body: Buffer.concat(parts),
                    contentType: String(response.headers["content-type"] ?? ""),
                    incusType: String(response.headers["x-incus-type"] ?? "")
                });
            });
            response.once("error", (error) => {
                clearTimeout(timer);
                reject(new EngineError("unreachable", error.message));
            });
        });
        if (payload) req.end(payload);
        else if (body && "stream" in body) {
            void (async () => {
                try {
                    for await (const chunk of body.stream) {
                        if (!req.write(chunk)) await new Promise((done) => req.once("drain", done));
                    }
                    req.end();
                } catch (caught) {
                    req.destroy(caught instanceof Error ? caught : new Error("upload failed"));
                }
            })();
        } else req.end();
    });
}
