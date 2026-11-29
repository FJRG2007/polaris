/**
 * A `fetch` for Node clients (Stream Deck, developer CLI) that reaches the same
 * Polaris on its local addresses with nothing installed: on a host the instance
 * published as one of its other addresses, the TLS chain must end in the local CA
 * learned over the usual address (`local-ca-pin.ts`). Every other URL - the usual
 * address included - goes to the ordinary `fetch`, with the system's trust.
 *
 * The chain is checked on the socket before a single byte of the request is
 * written, so a look-alike on the LAN never sees a header, a token or a body. A
 * chain that does not end in the pin is refused with a certificate error code, so
 * the failover reports the address as untrusted instead of using it.
 */

import tls from "node:tls";
import { isIP } from "node:net";
import https from "node:https";
import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import type { InstanceRecord } from "./instance-fallback.js";
import { bareHost, chainEndsInPin, pinScope, type ChainLink, type PinScope } from "./local-ca-pin.js";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const CONNECT_TIMEOUT_MS = 10_000;
const NULL_BODY = new Set([101, 204, 205, 304]);

/** An error the failover reads as a certificate problem (`isCertificateFailure`). */
function untrusted(host: string): Error {
    return Object.assign(new Error(`The certificate on ${host} is not this Polaris's own.`), {
        code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE"
    });
}

function toPem(raw: Buffer): string {
    const lines = raw.toString("base64").match(/.{1,64}/g) ?? [];
    return `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----\n`;
}

/** The peer's chain as `ChainLink`s, leaf first; a self-issued root ends it. */
function peerChain(socket: tls.TLSSocket): ChainLink | null {
    const leaf = socket.getPeerCertificate(true);
    if (!leaf?.raw) return null;
    const links: { data: string; issuerCert: ChainLink | null }[] = [];
    let current: tls.DetailedPeerCertificate | undefined = leaf;
    const seen = new Set<string>();
    while (current?.raw && links.length < 8 && !seen.has(current.fingerprint256)) {
        seen.add(current.fingerprint256);
        links.push({ data: toPem(current.raw), issuerCert: null });
        current = current.issuerCertificate;
    }
    for (let index = 0; index < links.length - 1; index++) links[index]!.issuerCert = links[index + 1]!;
    return links[0] ?? null;
}

/** A TLS socket to `host:port` whose chain ends in one of `pins`, or a refusal. */
export function pinnedSocket(
    host: string,
    port: number,
    pins: readonly string[],
    signal?: AbortSignal | null
): Promise<tls.TLSSocket> {
    return new Promise((resolve, reject) => {
        const socket = tls.connect({
            host,
            port,
            servername: isIP(host) ? undefined : host,
            // The system's trust does not know the local CA; the chain is checked
            // below against the pin, which is stricter than the system's trust.
            rejectUnauthorized: false,
            ALPNProtocols: ["http/1.1"]
        });
        const fail = (error: Error): void => {
            socket.destroy();
            reject(error);
        };
        const onAbort = (): void => fail(signal?.reason instanceof Error ? signal.reason : new Error("aborted"));
        if (signal?.aborted) return onAbort();
        signal?.addEventListener("abort", onAbort, { once: true });
        socket.setTimeout(CONNECT_TIMEOUT_MS, () =>
            fail(Object.assign(new Error(`${host} did not answer`), { code: "ETIMEDOUT" }))
        );
        socket.once("error", fail);
        socket.once("secureConnect", () => {
            signal?.removeEventListener("abort", onAbort);
            socket.setTimeout(0);
            socket.removeListener("error", fail);
            const chain = peerChain(socket);
            if (!chain || !chainEndsInPin(chain, host, pins)) return fail(untrusted(host));
            resolve(socket);
        });
    });
}

function headerRecord(headers: RequestInit["headers"]): Record<string, string> {
    const record: Record<string, string> = {};
    new Headers(headers).forEach((value, key) => {
        record[key] = value;
    });
    return record;
}

async function bodyBytes(body: RequestInit["body"]): Promise<Buffer | null> {
    if (body === undefined || body === null) return null;
    return Buffer.from(await new Response(body).arrayBuffer());
}

function toResponse(message: IncomingMessage, url: string): Response {
    const headers = new Headers();
    for (const [key, value] of Object.entries(message.headers)) {
        if (value === undefined) continue;
        for (const one of Array.isArray(value) ? value : [value]) headers.append(key, one);
    }
    const status = message.statusCode ?? 502;
    const body = NULL_BODY.has(status) ? null : (Readable.toWeb(message) as ReadableStream<Uint8Array>);
    if (!body) message.resume();
    const response = new Response(body, { status, statusText: message.statusMessage ?? "", headers });
    Object.defineProperty(response, "url", { value: url });
    return response;
}

/** One request over a pinned socket. Redirects are never followed. */
export async function pinnedRequest(url: string, init: RequestInit, pins: readonly string[]): Promise<Response> {
    const target = new URL(url);
    if (target.protocol !== "https:") throw untrusted(target.hostname);
    const host = bareHost(target.hostname);
    const port = Number(target.port || 443);
    const signal = init.signal ?? null;
    const body = await bodyBytes(init.body);
    const socket = await pinnedSocket(host, port, pins, signal);
    return new Promise((resolve, reject) => {
        const headers = headerRecord(init.headers);
        headers["host"] ??= target.host;
        if (body) headers["content-length"] = String(body.length);
        const request = https.request({
            method: init.method ?? "GET",
            host: target.hostname,
            port,
            path: `${target.pathname}${target.search}`,
            headers,
            createConnection: () => socket
        });
        const onAbort = (): void => {
            request.destroy(signal?.reason instanceof Error ? signal.reason : new Error("aborted"));
        };
        if (signal?.aborted) return onAbort();
        signal?.addEventListener("abort", onAbort, { once: true });
        request.once("error", (error) => {
            signal?.removeEventListener("abort", onAbort);
            reject(error);
        });
        request.once("response", (message) => {
            message.once("close", () => signal?.removeEventListener("abort", onAbort));
            resolve(toResponse(message, url));
        });
        request.end(body ?? undefined);
    });
}

/**
 * `base` for every URL, except a host inside `scope`, which goes over a socket
 * whose chain ends in the pin. With no scope (no published CA, a usual address
 * that is not https) it is `base` itself.
 */
export function pinnedFetchFor(scope: PinScope | null, base: Fetch): Fetch {
    if (!scope) return base;
    return (url, init = {}) => {
        let host: string;
        try {
            host = bareHost(new URL(url).hostname);
        } catch {
            return base(url, init);
        }
        return scope.hosts.includes(host) ? pinnedRequest(url, init, scope.pins) : base(url, init);
    };
}

/** The pinned fetch for one usual address and what was learned over it. */
export function pinnedFetch(primary: string, instance: InstanceRecord | null, base: Fetch): Fetch {
    return pinnedFetchFor(pinScope(primary, instance), base);
}
