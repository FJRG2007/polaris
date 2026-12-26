/**
 * Google Cast (CASTV2), the sender side.
 *
 * A Cast device listens on TLS port 8009. Each message is a protobuf
 * `CastMessage` behind a four-byte big-endian length, carrying a JSON payload in
 * a namespace: connection, heartbeat, receiver (launch an app, volume) and media
 * (load, play, pause, seek). The framing and the payloads are pure, so they are
 * asserted without a device; the socket is `CastConnection` at the bottom.
 */

import { connect, type TLSSocket } from "node:tls";
import { decode, enc, firstBytes, firstString, firstUint } from "./protobuf";

export const CAST_PORT = 8009;
export const NS_CONNECTION = "urn:x-cast:com.google.cast.tp.connection";
export const NS_HEARTBEAT = "urn:x-cast:com.google.cast.tp.heartbeat";
export const NS_RECEIVER = "urn:x-cast:com.google.cast.receiver";
export const NS_MEDIA = "urn:x-cast:com.google.cast.media";
/** The Default Media Receiver: plays a URL with no app of ours on the device. */
export const DEFAULT_MEDIA_RECEIVER = "CC1AD845";
export const SENDER_ID = "sender-polaris";
export const PLATFORM_ID = "receiver-0";

export interface CastMessage {
    readonly source: string;
    readonly destination: string;
    readonly namespace: string;
    readonly payload: Record<string, unknown>;
}

/** One message as it goes on the wire, length prefix included. */
export function encodeCastMessage(message: CastMessage): Buffer {
    const body = [
        ...enc.uint(1, 0),
        ...enc.string(2, message.source),
        ...enc.string(3, message.destination),
        ...enc.string(4, message.namespace),
        ...enc.uint(5, 0),
        ...enc.string(6, JSON.stringify(message.payload))
    ];
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length);
    return Buffer.concat([head, Buffer.from(body)]);
}

/** Whole messages out of what has arrived so far, and what is still partial. */
export function readCastMessages(buffer: Buffer): { messages: CastMessage[]; rest: Buffer } {
    const messages: CastMessage[] = [];
    let at = 0;
    while (buffer.length - at >= 4) {
        const length = buffer.readUInt32BE(at);
        if (length > 1_000_000) throw new Error("The device sent a message that is too large");
        if (buffer.length - at - 4 < length) break;
        const fields = decode(buffer.subarray(at + 4, at + 4 + length));
        at += 4 + length;
        const raw = firstString(fields, 6);
        // A binary payload is not something this sender asks for.
        if (raw === null || firstUint(fields, 5) === 1 || firstBytes(fields, 7)) continue;
        try {
            const payload = JSON.parse(raw) as Record<string, unknown>;
            messages.push({
                source: firstString(fields, 2) ?? "",
                destination: firstString(fields, 3) ?? "",
                namespace: firstString(fields, 4) ?? "",
                payload
            });
        } catch {
            // A payload that is not JSON is skipped rather than ending the link.
        }
    }
    return { messages, rest: buffer.subarray(at) };
}

export type CastPlayerState = "IDLE" | "PLAYING" | "PAUSED" | "BUFFERING" | "LOADING";

export interface CastMediaStatus {
    readonly mediaSessionId: number;
    readonly playerState: CastPlayerState;
    readonly position: number;
    readonly duration: number | null;
    readonly idleReason: string | null;
}

export interface CastReceiverStatus {
    readonly volume: number | null;
    readonly muted: boolean | null;
    readonly app: { readonly appId: string; readonly sessionId: string; readonly transportId: string; readonly name: string } | null;
}

function record(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/** The first media session of a MEDIA_STATUS payload, or null for an empty one. */
export function parseMediaStatus(payload: Record<string, unknown>): CastMediaStatus | null {
    if (payload.type !== "MEDIA_STATUS" || !Array.isArray(payload.status)) return null;
    const first = record(payload.status[0]);
    if (typeof first.mediaSessionId !== "number") return null;
    const duration = record(first.media).duration;
    return {
        mediaSessionId: first.mediaSessionId,
        playerState: (["IDLE", "PLAYING", "PAUSED", "BUFFERING", "LOADING"] as const).find((s) => s === first.playerState) ?? "IDLE",
        position: typeof first.currentTime === "number" ? first.currentTime : 0,
        duration: typeof duration === "number" ? duration : null,
        idleReason: typeof first.idleReason === "string" ? first.idleReason : null
    };
}

export function parseReceiverStatus(payload: Record<string, unknown>): CastReceiverStatus | null {
    if (payload.type !== "RECEIVER_STATUS") return null;
    const status = record(payload.status);
    const volume = record(status.volume);
    const apps = Array.isArray(status.applications) ? status.applications : [];
    const first = record(apps[0]);
    const app =
        typeof first.sessionId === "string" && typeof first.transportId === "string"
            ? {
                  appId: String(first.appId ?? ""),
                  sessionId: first.sessionId,
                  transportId: first.transportId,
                  name: String(first.displayName ?? "")
              }
            : null;
    return {
        volume: typeof volume.level === "number" ? Math.round(volume.level * 100) : null,
        muted: typeof volume.muted === "boolean" ? volume.muted : null,
        app
    };
}

/** What `/setup/eureka_info` says about a device, or null when it is not one. */
export function parseEurekaInfo(json: string): { name: string; model: string; manufacturer: string } | null {
    try {
        const info = record(JSON.parse(json));
        if (typeof info.name !== "string" || !info.name) return null;
        // Asked for with `params`, the maker and model come nested.
        const device = record(info.device_info);
        const word = (key: string): string => {
            const value = info[key] ?? device[key];
            return typeof value === "string" ? value : "";
        };
        return { name: info.name, model: word("model_name"), manufacturer: word("manufacturer") };
    } catch {
        return null;
    }
}

export interface LoadMedia {
    readonly url: string;
    readonly mime: string;
    readonly title: string;
    readonly live: boolean;
}

/** The media namespace's LOAD for the Default Media Receiver. */
export function loadPayload(media: LoadMedia, requestId: number): Record<string, unknown> {
    return {
        type: "LOAD",
        requestId,
        autoplay: true,
        currentTime: 0,
        media: {
            contentId: media.url,
            contentType: media.mime,
            streamType: media.live ? "LIVE" : "BUFFERED",
            metadata: { metadataType: 0, title: media.title }
        }
    };
}

/**
 * One TLS link to a device, with its heartbeat. Requests are answered by the
 * `requestId` they carried; anything else is handed to `onMessage`.
 */
export class CastConnection {
    private socket: TLSSocket | null = null;
    private buffer: Buffer = Buffer.alloc(0);
    private next = 1;
    private readonly waiting = new Map<number, (message: CastMessage) => void>();
    private beat: NodeJS.Timeout | null = null;
    private readonly connected = new Set<string>();
    onMessage: (message: CastMessage) => void = () => undefined;
    onClose: () => void = () => undefined;

    constructor(private readonly address: string) {}

    open(): Promise<void> {
        return new Promise((resolve, reject) => {
            // The certificate is the device's own, signed by a Google device CA
            // that is not in any trust store; the link carries nothing secret
            // and a stream address that expires.
            const socket = connect({ host: this.address, port: CAST_PORT, rejectUnauthorized: false }, () => {
                this.send(SENDER_ID, PLATFORM_ID, NS_CONNECTION, { type: "CONNECT" });
                this.beat = setInterval(() => this.send(SENDER_ID, PLATFORM_ID, NS_HEARTBEAT, { type: "PING" }), 5000);
                resolve();
            });
            socket.setTimeout(10_000, () => socket.destroy(new Error("The device did not answer")));
            socket.on("data", (chunk) => {
                this.buffer = Buffer.concat([this.buffer, chunk]);
                try {
                    const { messages, rest } = readCastMessages(this.buffer);
                    this.buffer = rest;
                    for (const message of messages) this.receive(message);
                } catch (error) {
                    socket.destroy(error as Error);
                }
            });
            socket.on("error", reject);
            socket.on("close", () => {
                this.close();
                this.onClose();
            });
            this.socket = socket;
        });
    }

    private receive(message: CastMessage): void {
        if (message.namespace === NS_HEARTBEAT) {
            if (message.payload.type === "PING") this.send(SENDER_ID, PLATFORM_ID, NS_HEARTBEAT, { type: "PONG" });
            return;
        }
        const id = message.payload.requestId;
        const waiter = typeof id === "number" ? this.waiting.get(id) : undefined;
        if (waiter) {
            this.waiting.delete(id as number);
            waiter(message);
        }
        this.onMessage(message);
    }

    send(source: string, destination: string, namespace: string, payload: Record<string, unknown>): void {
        this.socket?.write(encodeCastMessage({ source, destination, namespace, payload }));
    }

    /** Join an application's own channel once, before talking to it. */
    join(transportId: string): void {
        if (this.connected.has(transportId)) return;
        this.connected.add(transportId);
        this.send(SENDER_ID, transportId, NS_CONNECTION, { type: "CONNECT" });
    }

    request(destination: string, namespace: string, payload: Record<string, unknown>, timeoutMs = 10_000): Promise<CastMessage> {
        const requestId = this.next++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.waiting.delete(requestId);
                reject(new Error("The device did not answer"));
            }, timeoutMs);
            this.waiting.set(requestId, (message) => {
                clearTimeout(timer);
                resolve(message);
            });
            this.send(SENDER_ID, destination, namespace, { ...payload, requestId });
        });
    }

    /** The id the next request will carry, for a payload built before it. */
    nextRequestId(): number {
        return this.next;
    }

    close(): void {
        if (this.beat) clearInterval(this.beat);
        this.beat = null;
        this.socket?.destroy();
        this.socket = null;
    }
}
