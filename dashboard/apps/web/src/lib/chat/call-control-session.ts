/**
 * One end of the remote support session that carries a call's control input
 * (`call-control`): the socket to the relay, the PQ-hybrid handshake bound to
 * the code's secret digits, and the input frames, end to end encrypted.
 *
 * The person who asked is the viewer: it sends input on the `input` channel.
 * The sharer is the host: it already allowed control in the call, so it says
 * Allow to the relay as soon as the other end is there, answers the handshake
 * under a guard that refuses the code after three failed confirmations, and
 * hands every input message that opens and parses to `onInput`. Nothing is
 * read from a frame that does not open; a message that does not parse is
 * dropped.
 *
 * The socket is injected, so both ends run against each other in a test.
 */

import {
    SUPPORT_CHANNELS,
    supportInputBatchSchema,
    supportRelayMessageSchema,
    type SupportCode,
    type SupportInputEvent
} from "@polaris/core/support-protocol";
import {
    beginViewerHandshake,
    readSupportHandshakeFrame,
    supportHandshakeFrame,
    SupportCodeGuard,
    type SupportCipher,
    type HostHandshake
} from "@polaris/chat-crypto/support-session";

/** What the session needs of a WebSocket. */
export interface SupportSocket {
    binaryType: string;
    send(data: string | Uint8Array): void;
    close(code?: number): void;
    onopen: (() => void) | null;
    onmessage: ((event: { data: unknown }) => void) | null;
    onclose: (() => void) | null;
}

export interface SupportTicket {
    readonly token: string;
    readonly path: string;
}

export type ControlSessionEnd = "ended" | "refused" | "failed";

export interface ControlSessionOptions {
    readonly role: "host" | "viewer";
    readonly ticket: SupportTicket;
    readonly code: SupportCode;
    /** The address the socket is dialed on: this page's own. */
    readonly origin: string;
    /** What the handshake is bound to, the same whatever address each end uses; `origin` when the server names none. */
    readonly binding?: string;
    /** Host only: each batch of the controller's input, parsed. */
    readonly onInput?: (events: SupportInputEvent[]) => void;
    /** Viewer only: the session is up and input may be sent. */
    readonly onReady?: () => void;
    readonly onEnd: (why: ControlSessionEnd) => void;
    readonly open?: (url: string, protocols: string[]) => SupportSocket;
}

export interface ControlSession {
    /** Viewer only: send one batch of input; dropped until the session is up. */
    send(events: readonly SupportInputEvent[]): void;
    close(): void;
}

function socketUrl(origin: string, path: string): string {
    const url = new URL(path, origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    return url.toString();
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function startControlSession(options: ControlSessionOptions): ControlSession {
    const open =
        options.open ??
        ((url, protocols) => new WebSocket(url, protocols) as unknown as SupportSocket);
    const socket = open(socketUrl(options.origin, options.ticket.path), [options.ticket.token]);
    socket.binaryType = "arraybuffer";
    let session: string | null = null;
    let cipher: SupportCipher | null = null;
    let finished = false;
    let viewerFinish:
        ((reply: Uint8Array) => Promise<{ confirm: Uint8Array; cipher: SupportCipher }>) | null =
        null;
    let hostFinish: HostHandshake["finish"] | null = null;
    const guard = new SupportCodeGuard();
    let queue: Promise<void> = Promise.resolve();

    const end = (why: ControlSessionEnd) => {
        if (finished) return;
        finished = true;
        try {
            socket.close(1000);
        } catch {
            // Already closed.
        }
        options.onEnd(why);
    };
    const binding = () => ({
        session: session!,
        rendezvous: options.code.rendezvous,
        origin: options.binding ?? options.origin
    });

    const onText = async (text: string) => {
        let parsed;
        try {
            parsed = supportRelayMessageSchema.safeParse(JSON.parse(text));
        } catch {
            return;
        }
        if (!parsed.success) return;
        const message = parsed.data;
        if (message.type === "ready") session = message.session;
        else if (message.type === "bye")
            end(
                message.reason === "stopped" || message.reason === "peer_left" ? "ended" : "refused"
            );
        else if (message.type === "consent" && message.decision === "deny") end("refused");
        else if (message.type === "peer" && message.state === "joined" && session) {
            if (options.role === "host") {
                socket.send(
                    JSON.stringify({ type: "consent", decision: "allow", mode: "control" })
                );
            } else {
                const handshake = await beginViewerHandshake(options.code.secret, binding());
                viewerFinish = handshake.finish;
                socket.send(supportHandshakeFrame(handshake.hello, 0));
            }
        }
    };

    const onBinary = async (frame: Uint8Array) => {
        if (!session) return;
        if (cipher) {
            if (options.role !== "host") return;
            const opened = await cipher.open(frame).catch(() => null);
            if (!opened || opened.channel !== SUPPORT_CHANNELS.input) return;
            let batch;
            try {
                batch = supportInputBatchSchema.safeParse(
                    JSON.parse(decoder.decode(opened.payload))
                );
            } catch {
                return;
            }
            if (batch.success) options.onInput?.(batch.data);
            return;
        }
        const message = readSupportHandshakeFrame(frame);
        if (options.role === "host") {
            if (!hostFinish) {
                const handshake = await guard.answer(options.code.secret, binding(), message);
                hostFinish = handshake.finish;
                socket.send(supportHandshakeFrame(handshake.reply, 0));
                return;
            }
            cipher = await hostFinish(message);
            return;
        }
        if (!viewerFinish) return;
        const done = await viewerFinish(message);
        socket.send(supportHandshakeFrame(done.confirm, 1));
        cipher = done.cipher;
        options.onReady?.();
    };

    socket.onopen = () => socket.send(JSON.stringify({ type: "hello", v: 1 }));
    socket.onmessage = (event) => {
        const data = event.data;
        queue = queue
            .then(() =>
                typeof data === "string"
                    ? onText(data)
                    : onBinary(new Uint8Array(data as ArrayBuffer))
            )
            .catch(() => end("failed"));
    };
    socket.onclose = () => end("ended");

    return {
        send(events) {
            if (options.role !== "viewer" || !cipher || finished || events.length === 0) return;
            const held = cipher;
            const payload = encoder.encode(JSON.stringify(events));
            queue = queue.then(async () => {
                if (!finished) socket.send(await held.seal(SUPPORT_CHANNELS.input, payload));
            });
        },
        close() {
            if (!finished && session) {
                try {
                    socket.send(JSON.stringify({ type: "bye", reason: "stopped" }));
                } catch {
                    // The socket is going anyway.
                }
            }
            end("ended");
        }
    };
}
