/**
 * How Polaris talks HTTP to a router or a controller on the LAN.
 *
 * Network equipment ships a self-signed certificate, so ordinary verification
 * has nothing to check against. Instead the operator is shown the certificate's
 * SHA-256 when the equipment is added, and every later connection is refused
 * unless the device presents that same certificate - checked right after the
 * handshake, before a single byte of the request (or its credentials) is sent.
 *
 * Server-only. Requests go through a `Transport` so tests replay recorded answers.
 */

import { Agent, buildConnector, fetch } from "undici";
import { baseUrl, ipVersion, type Scheme } from "./schema";
import { connect as tlsConnect, type TLSSocket } from "node:tls";

export interface TransportRequest {
    readonly method: "GET" | "PUT" | "PATCH" | "DELETE" | "POST";
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: string;
}

export interface TransportAnswer {
    readonly status: number;
    /** `set-cookie` lines, one per cookie. */
    readonly cookies: readonly string[];
    readonly header: (name: string) => string | null;
    readonly text: string;
}

export type Transport = (request: TransportRequest) => Promise<TransportAnswer>;

/** Long enough for a busy router, short enough that a screen is never held for long. */
export const REQUEST_TIMEOUT_MS = 15_000;
const HANDSHAKE_TIMEOUT_MS = 6_000;

/** The device presented another certificate than the one accepted. */
export class PinMismatchError extends Error {
    constructor(readonly presented: string) {
        super("certificate changed");
        this.name = "PinMismatchError";
    }
}

/** The device could not be reached at all: refused, timed out, no route. */
export class UnreachableError extends Error {
    constructor(cause: unknown) {
        super("unreachable", { cause });
        this.name = "UnreachableError";
    }
}

const agents = new Map<string, Agent>();

/** A pinned agent. Kept per pin so the reads of one screen share connections. */
function pinnedAgent(fingerprint: string, fresh = false): Agent {
    const known = fresh ? undefined : agents.get(fingerprint);
    if (known) return known;
    // No session resumption: a resumed TLS session presents no certificate, so the
    // pin check refused every connection after the first and a device that was up
    // read as unreachable (the UniFi controller sat in "Starting" for good).
    const base = buildConnector({
        rejectUnauthorized: false,
        timeout: HANDSHAKE_TIMEOUT_MS,
        maxCachedSessions: 0
    });
    const agent = new Agent({
        keepAliveTimeout: 10_000,
        connect: (options, callback) =>
            base(options, (error, socket) => {
                if (error || !socket) return callback(error ?? new Error("no socket"), null);
                const presented =
                    (socket as TLSSocket).getPeerCertificate?.()?.fingerprint256 ?? "";
                if (presented !== fingerprint) {
                    socket.destroy();
                    return callback(new PinMismatchError(presented), null);
                }
                callback(null, socket);
            })
    });
    if (!fresh) agents.set(fingerprint, agent);
    return agent;
}

function unwrap(error: unknown): unknown {
    let current = error;
    for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
        if (current instanceof PinMismatchError) return current;
        current = current.cause;
    }
    return error;
}

/**
 * The transport for one device: pinned over HTTPS, plain over HTTP. `fresh` opens
 * new connections rather than reusing kept ones, to prove a device is still
 * reachable after a change, not merely that an old connection survived it.
 */
export function httpTransport(fingerprint: string | null, fresh = false): Transport {
    const kept = fingerprint && !fresh ? pinnedAgent(fingerprint) : undefined;
    return async (request) => {
        if (request.url.startsWith("https:") && !fingerprint) throw new PinMismatchError("");
        const dispatcher = fresh
            ? fingerprint
                ? pinnedAgent(fingerprint, true)
                : new Agent({ pipelining: 0 })
            : kept;
        try {
            const response = await fetch(request.url, {
                method: request.method,
                headers: request.headers,
                body: request.body,
                dispatcher,
                redirect: "manual",
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
            });
            const text = await response.text();
            return {
                status: response.status,
                cookies: response.headers.getSetCookie(),
                header: (name) => response.headers.get(name),
                text
            };
        } catch (error) {
            const cause = unwrap(error);
            if (cause instanceof PinMismatchError) throw cause;
            throw new UnreachableError(error);
        } finally {
            if (fresh) void dispatcher?.destroy().catch(() => undefined);
        }
    };
}

/**
 * The SHA-256 of the certificate a device presents, read without trusting it,
 * for the operator to accept. Nothing is sent over the connection.
 */
export function readFingerprint(target: {
    scheme: Scheme;
    host: string;
    port: number;
}): Promise<string> {
    if (target.scheme !== "https") return Promise.resolve("");
    return new Promise((resolve, reject) => {
        const socket = tlsConnect({
            host: target.host,
            port: target.port,
            rejectUnauthorized: false,
            servername: ipVersion(target.host) === 0 ? target.host : undefined,
            timeout: HANDSHAKE_TIMEOUT_MS
        });
        const fail = (error: unknown) => {
            socket.destroy();
            reject(new UnreachableError(error));
        };
        socket.once("secureConnect", () => {
            const fingerprint = socket.getPeerCertificate()?.fingerprint256 ?? "";
            socket.end();
            if (fingerprint) resolve(fingerprint);
            else reject(new UnreachableError(new Error(`no certificate at ${baseUrl(target)}`)));
        });
        socket.once("timeout", () => fail(new Error("timeout")));
        socket.once("error", fail);
    });
}
