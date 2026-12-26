/**
 * The helping end of the relay socket (docs/remote-support-plan.md, phase 3):
 * the handshake, the encrypted frames and what crosses. Free of the DOM, so the
 * tests drive it against the helped end's own handshake.
 *
 * Nothing of the screen is read before the helped person says Allow: the relay
 * passes only handshake frames until then, and nothing is sent as input unless
 * that person also gave control.
 */

import {
    SUPPORT_CHANNELS,
    SUPPORT_FLAGS,
    SUPPORT_INPUT_BATCH,
    SUPPORT_MESSAGE_BYTES,
    decodeSupportFrame,
    decodeSupportVideo,
    readSupportEndReason,
    supportControlMessageSchema,
    supportRelayMessageSchema,
    type SupportCode,
    type SupportControlMessage,
    type SupportEndReason,
    type SupportInputEvent,
    type SupportVideoChunk
} from "@polaris/core/support-protocol";
import {
    beginViewerHandshake,
    readSupportHandshakeFrame,
    supportHandshakeFrame,
    type SupportCipher,
    type ViewerHandshake
} from "@polaris/chat-crypto/support-session";

export interface ViewerSocket {
    binaryType: string;
    send(data: string | Uint8Array): void;
    close(code?: number): void;
    onopen: (() => void) | null;
    onmessage: ((event: { data: unknown }) => void) | null;
    onclose: ((event?: { reason?: string }) => void) | null;
}

/** `waiting`: nobody there yet. `asking`: the code matched, the person decides. */
export type ViewerPhase = "waiting" | "connecting" | "asking" | "live" | "ended";

/** Why it ended. `lost` is a socket that closed without a word. */
export type ViewerEnd = SupportEndReason | "lost";

export type SupportDisplayInfo = Extract<
    SupportControlMessage,
    { type: "displays" }
>["displays"][number];
export type VideoFormat = Extract<SupportControlMessage, { type: "video-format" }>;

export interface ViewerEvents {
    phase(phase: ViewerPhase, end: ViewerEnd | null): void;
    /** The other computer's name, as its hello said. */
    peer?(name: string): void;
    control?(allowed: boolean): void;
    paused?(paused: boolean): void;
    displays?(displays: readonly SupportDisplayInfo[]): void;
    format?(format: VideoFormat): void;
    video?(chunk: SupportVideoChunk): void;
}

export interface ViewerOptions {
    readonly url: string;
    readonly token: string;
    readonly code: SupportCode;
    /** What the handshake is bound to, as the server named it. */
    readonly binding: string;
    readonly events: ViewerEvents;
    readonly open?: (url: string, protocols: string[]) => ViewerSocket;
    readonly pingMs?: number;
}

export interface ViewerSession {
    sendInput(events: readonly SupportInputEvent[]): void;
    showDisplay(id: string): void;
    requestKeyframe(display: string): void;
    end(): void;
}

const PING_MS = 30_000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function startViewerSession(options: ViewerOptions): ViewerSession {
    const open =
        options.open ??
        ((url, protocols) => new WebSocket(url, protocols) as unknown as ViewerSocket);
    const socket = open(options.url, [options.token]);
    socket.binaryType = "arraybuffer";
    const { events } = options;
    let phase: ViewerPhase = "waiting";
    let session = "";
    let handshake: ViewerHandshake | null = null;
    let cipher: SupportCipher | null = null;
    let handshakes = 0;
    let canControl = false;
    let display = "";
    /** Messages are handled and sent one at a time, so order holds across awaits. */
    let incoming: Promise<unknown> = Promise.resolve();
    let outgoing: Promise<unknown> = Promise.resolve();
    let parts: Uint8Array[] | null = null;
    let partBytes = 0;
    let lastFrame: { epoch: number; counter: number } | null = null;
    /** A frame was dropped on the way: deltas make no picture until a keyframe. */
    let broken = true;

    const ping = setInterval(
        () => socket.send(JSON.stringify({ type: "ping" })),
        options.pingMs ?? PING_MS
    );

    function move(next: ViewerPhase, why: ViewerEnd | null = null): void {
        if (phase === "ended") return;
        phase = next;
        events.phase(next, why);
    }

    function finish(why: ViewerEnd, say = true): void {
        if (phase === "ended") return;
        clearInterval(ping);
        if (say) {
            try {
                socket.send(
                    JSON.stringify({ type: "bye", reason: why === "lost" ? "stopped" : why })
                );
            } catch {
                // The socket is going anyway.
            }
        }
        cipher = null;
        move("ended", why);
        try {
            socket.close(1000);
        } catch {
            // Already closed.
        }
    }

    function seal(
        channel: typeof SUPPORT_CHANNELS.control | typeof SUPPORT_CHANNELS.input,
        value: unknown
    ): void {
        const held = cipher;
        if (!held || phase !== "live") return;
        outgoing = outgoing
            .then(async () => {
                const frame = await held.seal(channel, encoder.encode(JSON.stringify(value)));
                if (cipher === held) socket.send(frame);
            })
            .catch(() => finish("protocol"));
    }

    async function onText(raw: string): Promise<void> {
        const parsed = supportRelayMessageSchema.safeParse(JSON.parse(raw));
        if (!parsed.success) return finish("protocol");
        const message = parsed.data;
        if (message.type === "ready") session = message.session;
        else if (message.type === "bye") finish(message.reason, false);
        else if (message.type === "consent") {
            if (message.decision === "deny") return finish("denied", false);
            if (cipher) move("live");
        } else if (message.type === "peer") {
            // The other end's keys are only good for that socket.
            if (message.state === "left") return finish("peer_left", false);
            if (message.name) events.peer?.(message.name);
            if (!session || cipher) return;
            move("connecting");
            handshake = await beginViewerHandshake(options.code.secret, {
                session,
                rendezvous: options.code.rendezvous,
                origin: options.binding
            });
            socket.send(supportHandshakeFrame(handshake.hello, handshakes++));
        }
    }

    async function onBinary(data: Uint8Array): Promise<void> {
        const header = decodeSupportFrame(data);
        if (header.channel === SUPPORT_CHANNELS.handshake) {
            const pending = handshake;
            if (!pending || cipher) return;
            handshake = null;
            let done;
            try {
                done = await pending.finish(readSupportHandshakeFrame(data));
            } catch {
                return finish("confirm_failed");
            }
            socket.send(supportHandshakeFrame(done.confirm, handshakes++));
            cipher = done.cipher;
            move("asking");
            return;
        }
        if (!cipher) return;
        const gap =
            lastFrame !== null &&
            lastFrame.epoch === header.epoch &&
            header.counter !== lastFrame.counter + 1;
        lastFrame = { epoch: header.epoch, counter: header.counter };
        if (gap) {
            parts = null;
            broken = true;
            if (display) seal(SUPPORT_CHANNELS.control, { type: "keyframe", display });
        }
        const frame = await cipher.open(data).catch(() => null);
        if (!frame) return;
        if (frame.flags & SUPPORT_FLAGS.first) {
            parts = [];
            partBytes = 0;
        }
        if (!parts) return;
        parts.push(frame.payload);
        partBytes += frame.payload.length;
        if (partBytes > SUPPORT_MESSAGE_BYTES) return finish("protocol");
        if (!(frame.flags & SUPPORT_FLAGS.last)) return;
        const message = new Uint8Array(partBytes);
        let at = 0;
        for (const part of parts) {
            message.set(part, at);
            at += part.length;
        }
        parts = null;
        if (frame.channel === SUPPORT_CHANNELS.video) {
            const chunk = decodeSupportVideo(message);
            if (broken && !chunk.keyframe) return;
            broken = false;
            events.video?.(chunk);
        } else if (frame.channel === SUPPORT_CHANNELS.control) onControl(message);
    }

    function onControl(message: Uint8Array): void {
        const parsed = supportControlMessageSchema.safeParse(JSON.parse(decoder.decode(message)));
        if (!parsed.success) return;
        const control = parsed.data;
        if (control.type === "permissions") {
            canControl = control.permissions.control;
            events.control?.(canControl);
        } else if (control.type === "paused") events.paused?.(control.paused);
        else if (control.type === "displays") events.displays?.(control.displays);
        else if (control.type === "video-format") {
            display = control.display;
            broken = true;
            events.format?.(control);
        } else if (control.type === "end") finish(control.reason, false);
    }

    socket.onopen = () => socket.send(JSON.stringify({ type: "hello", v: 1 }));
    socket.onmessage = (event) => {
        const data = event.data;
        incoming = incoming
            .then(() =>
                typeof data === "string"
                    ? onText(data)
                    : onBinary(new Uint8Array(data as ArrayBuffer))
            )
            .catch(() => finish("protocol"));
    };
    socket.onclose = (event) => {
        const reason = readSupportEndReason(event?.reason);
        // Queued behind what already arrived, so a "bye" before the close is read first.
        incoming = incoming.then(() => finish(reason ?? "lost", false));
    };

    return {
        sendInput(batch) {
            if (!canControl || batch.length === 0) return;
            for (let at = 0; at < batch.length; at += SUPPORT_INPUT_BATCH)
                seal(SUPPORT_CHANNELS.input, batch.slice(at, at + SUPPORT_INPUT_BATCH));
        },
        showDisplay(id) {
            seal(SUPPORT_CHANNELS.control, { type: "display", id });
        },
        requestKeyframe(id) {
            broken = true;
            seal(SUPPORT_CHANNELS.control, { type: "keyframe", display: id });
        },
        end() {
            finish("stopped");
        }
    };
}
