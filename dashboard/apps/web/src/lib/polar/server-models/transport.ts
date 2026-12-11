/**
 * How Polaris reaches the model server (Ollama) it runs on one of its servers.
 *
 * Ollama answers anybody who can reach its port and has no sign-in of its own,
 * so its port is never published where the network can see it:
 *
 * - On this machine it binds the address the dashboard dials every deployed
 *   service on (`localDialHost`, normally the Docker gateway), resolved to an IP
 *   at install, and an install whose address would be public is refused.
 * - On another machine it binds that machine's loopback, and every request rides
 *   an SSH channel forwarded to it, with the connection and pinned host key
 *   Polaris already holds - the same path the mail server's management port uses.
 *
 * Containers on the deployment's own proxy network can still reach it by name;
 * that network is Polaris's, not the operator's LAN.
 */

import http from "node:http";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { Readable } from "node:stream";
import { forwardOut } from "@polaris/ssh";
import { lookup } from "node:dns/promises";
import { isIP, type Socket } from "node:net";
import { borrowSsh } from "@/lib/connection-pool";
import { localDialHost } from "@/lib/deploy/dial";
import { hostPortForApp } from "@/lib/deploy/host-port";
import { getHostConnectionUnscoped } from "@/lib/host-service";

/** Where one model server's port is. */
export type EngineEndpoint =
    | { readonly kind: "local"; readonly host: string; readonly port: number }
    | { readonly kind: "remote"; readonly hostId: string; readonly port: number };

/** Raised when the model server cannot be reached at all. */
export class EngineUnreachable extends Error {
    public constructor(message: string) {
        super(message);
        this.name = "EngineUnreachable";
    }
}

/** Why a model server may not be published on an address, or null. Pure. */
export function bindRefusal(address: string): "public" | null {
    if (isIP(address) === 0) return "public";
    // Every interface is the network too.
    if (address === "0.0.0.0" || address === "::") return "public";
    return core.isPrivateIp(address) ? null : "public";
}

/**
 * The address a new model server on `serverId` publishes its port on, or why
 * there is none: loopback on another server (reached over SSH), the address
 * this dashboard dials local services on here, resolved to an IP.
 */
export async function engineBindAddress(
    serverId: string
): Promise<{ address: string } | { refusal: "public" | "unknown" }> {
    if (serverId !== core.LOCAL_SERVER_ID) return { address: "127.0.0.1" };
    const host = await localDialHost();
    if (!host) return { refusal: "unknown" };
    let address = host;
    if (isIP(host) === 0) {
        try {
            address = (await lookup(host)).address;
        } catch {
            return { refusal: "unknown" };
        }
    }
    const refusal = bindRefusal(address);
    return refusal ? { refusal } : { address };
}

/** The endpoint of the model server installed as `installedAppId`. */
export async function engineEndpoint(installedAppId: string): Promise<EngineEndpoint> {
    const install = await prisma.installedApp.findUnique({
        where: { id: installedAppId },
        select: { applicationId: true }
    });
    const app = install?.applicationId
        ? await prisma.application.findUnique({
              where: { id: install.applicationId },
              select: { id: true, sourceConfig: true, target: { select: { kind: true, hostId: true } } }
          })
        : null;
    if (!app) throw new EngineUnreachable("The model server no longer exists.");
    let source: { hostPort?: unknown; hostIp?: unknown } = {};
    try {
        source = JSON.parse(app.sourceConfig) as typeof source;
    } catch {
        // A config that does not parse publishes on the derived port, as Deploy does.
    }
    const port = typeof source.hostPort === "number" ? source.hostPort : hostPortForApp(app.id);
    if (app.target.kind === "local" || !app.target.hostId) {
        // The address it was published on, which is the only one it answers on.
        const host = typeof source.hostIp === "string" && isIP(source.hostIp) !== 0 ? source.hostIp : await localDialHost();
        if (!host) throw new EngineUnreachable("Polaris does not know this machine's address yet.");
        return { kind: "local", host, port };
    }
    return { kind: "remote", hostId: app.target.hostId, port };
}

/** The path and query a request names, whatever base it was written against. */
function pathOf(input: RequestInfo | URL): string {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://engine");
    return `${url.pathname}${url.search}`;
}

/**
 * A `fetch` that sends every request to one model server, whatever host the
 * caller wrote (the AI SDK is given `http://engine/v1`). The answer streams:
 * a chat turn reads its tokens as they arrive.
 */
export function engineFetch(installedAppId: string): typeof fetch {
    return endpointFetch(() => engineEndpoint(installedAppId));
}

/**
 * The same `fetch` for any port Polaris publishes the same way - a llama.cpp
 * runner beside the model server (`local-models/llama.ts`) - read from
 * `resolve` on every request.
 */
export function endpointFetch(resolve: () => Promise<EngineEndpoint>): typeof fetch {
    const send = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const endpoint = await resolve();
        const path = pathOf(input);
        if (endpoint.kind === "local") {
            try {
                return await fetch(`http://${endpoint.host}:${endpoint.port}${path}`, { ...init, cache: "no-store" });
            } catch (error) {
                if (init?.signal?.aborted) throw error;
                throw new EngineUnreachable("The model server is not answering on this machine.");
            }
        }
        return overSsh(endpoint, path, new Request(`http://engine${path}`, init), init?.signal ?? undefined);
    };
    return send as typeof fetch;
}

/** A status that carries no body, which `Response` refuses one for. */
function bodyless(status: number): boolean {
    return status === 204 || status === 205 || status === 304;
}

async function overSsh(
    endpoint: Extract<EngineEndpoint, { kind: "remote" }>,
    path: string,
    request: Request,
    signal: AbortSignal | undefined
): Promise<Response> {
    const connection = await getHostConnectionUnscoped(endpoint.hostId);
    const lease = await borrowSsh("exec", endpoint.hostId, {
        host: connection.address,
        port: connection.port,
        username: connection.username,
        auth: connection.auth,
        pinnedHostKey: connection.hostKey
    }).catch(() => {
        throw new EngineUnreachable("Polaris could not reach the server the model server runs on.");
    });
    let released = false;
    const release = () => {
        if (released) return;
        released = true;
        lease.release();
    };
    try {
        const channel = await forwardOut(lease.client, "127.0.0.1", endpoint.port).catch(() => {
            throw new EngineUnreachable("The model server is not answering on its server.");
        });
        // http's client asks these of a socket; an SSH channel has none of them.
        const socket = channel as unknown as Socket & Record<string, unknown>;
        for (const name of ["setTimeout", "setNoDelay", "setKeepAlive", "ref", "unref"]) {
            if (typeof socket[name] !== "function") socket[name] = () => socket;
        }
        const body = request.body ? Buffer.from(await request.arrayBuffer()) : null;
        const headers: Record<string, string> = {};
        request.headers.forEach((value, name) => {
            headers[name] = value;
        });
        headers.host = `127.0.0.1:${endpoint.port}`;
        if (body) headers["content-length"] = String(body.length);
        return await new Promise<Response>((resolve, reject) => {
            const outgoing = http.request(
                { method: request.method, path, headers, createConnection: () => socket },
                (incoming) => {
                    incoming.once("close", release);
                    const answer = new Headers();
                    for (const [name, value] of Object.entries(incoming.headers)) {
                        if (value === undefined) continue;
                        answer.set(name, Array.isArray(value) ? value.join(", ") : value);
                    }
                    const status = incoming.statusCode ?? 502;
                    if (bodyless(status)) incoming.resume();
                    resolve(
                        new Response(bodyless(status) ? null : (Readable.toWeb(incoming) as ReadableStream<Uint8Array>), {
                            status,
                            headers: answer
                        })
                    );
                }
            );
            outgoing.once("error", (error) => {
                release();
                reject(signal?.aborted ? error : new EngineUnreachable("The model server stopped answering."));
            });
            if (signal) {
                if (signal.aborted) outgoing.destroy(signal.reason as Error);
                else signal.addEventListener("abort", () => outgoing.destroy(signal.reason as Error), { once: true });
            }
            outgoing.end(body ?? undefined);
        });
    } catch (error) {
        release();
        throw error;
    }
}
