/**
 * The loopback gateway behind "Direct from this computer". It speaks the same
 * two protocols as the deploy sidecar's desktop gateway (desktop-gateway.mjs) -
 * RDCleanPath for IronRDP, a byte relay for noVNC - but listens on 127.0.0.1
 * only and dials from this computer, so a desktop reachable over the person's
 * own network (their Tailscale, their LAN) opens even when the Polaris server
 * cannot reach it.
 *
 * The sign-in never crosses it in clear: IronRDP runs CredSSP over the TLS the
 * computer itself terminates, and VNC authentication is end to end. What the
 * gateway guards is the dial: it goes only to the computer a one-time ticket
 * was issued for, and only for the Polaris page that asked
 * (shared/remote-desktop.ts).
 */

import net from "node:net";
import http from "node:http";
import { randomBytes } from "node:crypto";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import * as rdcp from "../../../../dashboard/apps/web/rdcleanpath.mjs";
import { hostPort, probeFailure, TicketStore, type OpenResult, type ProbeResult, type RemoteDesktopTarget } from "@/shared/remote-desktop";

const PROBE_TIMEOUT_MS = 3000;

const tickets = new TicketStore();
let listening: Promise<number> | null = null;

function toBuffer(data: RawData): Buffer {
    if (Buffer.isBuffer(data)) return data;
    if (Array.isArray(data)) return Buffer.concat(data);
    return Buffer.from(data);
}

/** Whether this computer can open a TCP connection to the target, and how fast. */
export function probe(target: RemoteDesktopTarget, timeoutMs = PROBE_TIMEOUT_MS): Promise<ProbeResult> {
    return new Promise((resolve) => {
        const started = performance.now();
        const socket = net.connect({ host: target.host, port: target.port });
        let done = false;
        const finish = (result: ProbeResult) => {
            if (done) return;
            done = true;
            socket.destroy();
            resolve(result);
        };
        socket.setTimeout(timeoutMs, () => finish({ reachable: false, reason: "timeout" }));
        socket.once("connect", () => finish({ reachable: true, ms: Math.round(performance.now() - started) }));
        socket.once("error", (error) => finish({ reachable: false, reason: probeFailure(error) }));
    });
}

/** Relays carrying a session now: an update never restarts under one. */
let relaysOpen = 0;

export function remoteDesktopsOpen(): number {
    return relaysOpen;
}

/** Bytes both ways until either side ends, pausing the computer while the page falls behind. */
export function relay(ws: WebSocket, remote: net.Socket, leftover?: Buffer): void {
    relaysOpen++;
    let counted = true;
    if (leftover?.length) remote.write(leftover);
    (ws as unknown as { _socket?: net.Socket; })._socket?.setNoDelay(true);
    remote.setNoDelay(true);
    let draining = false;
    remote.on("data", (chunk: Buffer) => {
        if (ws.readyState !== ws.OPEN) return;
        ws.send(chunk, { binary: true });
        if (draining || ws.bufferedAmount <= rdcp.RELAY_HIGH_WATER) return;
        draining = true;
        remote.pause();
        const wait = setInterval(() => {
            if (ws.readyState === ws.OPEN && ws.bufferedAmount >= rdcp.RELAY_LOW_WATER) return;
            clearInterval(wait);
            draining = false;
            remote.resume();
        }, 10);
    });
    ws.on("message", (data: RawData) => remote.write(toBuffer(data)));
    const end = () => {
        if (counted) relaysOpen--;
        counted = false;
        remote.destroy();
        if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close(1000);
    };
    remote.on("close", end);
    remote.on("error", end);
    ws.on("close", end);
    ws.on("error", end);
    remote.resume();
}

function dial(target: RemoteDesktopTarget): Promise<net.Socket> {
    return new Promise((resolve, reject) => {
        const socket = net.connect({ host: target.host, port: target.port });
        socket.setTimeout(rdcp.CONNECT_TIMEOUT_MS, () => {
            socket.destroy();
            reject(Object.assign(new Error("connect timed out"), { code: "ETIMEDOUT" }));
        });
        socket.once("connect", () => {
            socket.setTimeout(0);
            socket.pause();
            resolve(socket);
        });
        socket.once("error", reject);
    });
}

async function openRdp(ws: WebSocket, request: Buffer, leftover: Buffer, origin: string | undefined): Promise<void> {
    let fields: rdcp.RdCleanPathRequest;
    try {
        fields = rdcp.decodeRequest(request);
    } catch {
        return ws.close(4002);
    }
    // The ticket names the computer; the destination the page sent is not what is dialed.
    const target = tickets.redeem(fields.proxyAuth, "rdp", origin);
    if (!target) {
        ws.send(rdcp.encodeError({ httpStatus: 403 }));
        return ws.close(4001);
    }
    if (!fields.x224) {
        ws.send(rdcp.encodeError({ httpStatus: 400 }));
        return ws.close(4002);
    }
    let remote: net.Socket;
    try {
        remote = await dial(target);
    } catch (error) {
        ws.send(rdcp.encodeError({ wsa: rdcp.wsaCode(error) }));
        return ws.close(4004);
    }
    let handshake: Awaited<ReturnType<typeof rdcp.rdpHandshakeRetrying>>;
    try {
        handshake = await rdcp.rdpHandshakeRetrying(remote, fields.x224, () => dial(target));
    } catch (error) {
        console.error(`polaris desktop: RDP handshake failed - ${(error as NodeJS.ErrnoException)?.code ?? (error as Error)?.message}`);
        ws.send(rdcp.encodeError({ tlsAlert: rdcp.handshakeAlert(error), httpStatus: rdcp.handshakeStatus(error) }));
        return ws.close(4005);
    }
    if (ws.readyState !== ws.OPEN) return void handshake.secure.destroy();
    ws.send(rdcp.encodeResponse({ x224: handshake.x224, certChain: handshake.certChain, serverAddr: hostPort(target) }));
    relay(ws, handshake.secure, leftover);
}

/** IronRDP's first message is the RDCleanPath request; anything after it belongs to the session. */
function acceptRdp(ws: WebSocket, origin: string | undefined): void {
    let held = Buffer.alloc(0);
    const onMessage = (data: RawData) => {
        held = Buffer.concat([held, toBuffer(data)]);
        if (held.length > rdcp.MAX_REQUEST_BYTES) {
            ws.off("message", onMessage);
            return ws.close(4002);
        }
        const length = rdcp.pduLength(held);
        if (length === null || held.length < length) return;
        ws.off("message", onMessage);
        void openRdp(ws, held.subarray(0, length), held.subarray(length), origin);
    };
    ws.on("message", onMessage);
}

async function acceptVnc(ws: WebSocket, token: string | undefined, origin: string | undefined): Promise<void> {
    const target = tickets.redeem(token, "vnc", origin);
    if (!target) return ws.close(4001);
    try {
        relay(ws, await dial(target));
    } catch {
        ws.close(4004);
    }
}

function start(): Promise<number> {
    const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
    const server = http.createServer((_request, response) => {
        response.writeHead(404).end();
    });
    server.on("upgrade", (request, socket, head) => {
        const path = (request.url ?? "").split("?")[0];
        const origin = typeof request.headers.origin === "string" ? request.headers.origin : undefined;
        // A page always sends its origin; a request without one is not from Polaris.
        if ((path !== "/rdp" && path !== "/vnc") || !origin) return void socket.destroy();
        const token = request.headers["sec-websocket-protocol"]?.split(",")[0]?.trim();
        wss.handleUpgrade(request, socket, head, (ws) => {
            if (path === "/rdp") acceptRdp(ws, origin);
            else void acceptVnc(ws, token, origin);
        });
    });
    return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            if (address && typeof address === "object") resolve(address.port);
            else reject(new Error("no port"));
        });
    });
}

/** The loopback address for this target, with a ticket only `origin` can use. Starts the gateway on first use. */
export async function open(target: RemoteDesktopTarget, origin: string): Promise<OpenResult> {
    listening ??= start().catch((error: unknown) => {
        listening = null;
        throw error;
    });
    const port = await listening;
    const token = randomBytes(24).toString("base64url");
    tickets.issue(token, target, origin);
    return { ok: true, url: `ws://127.0.0.1:${port}/${target.protocol}`, token };
}
