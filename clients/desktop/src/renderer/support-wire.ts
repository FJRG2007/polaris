/**
 * The helped end of the relay socket: the handshake, the encryption and what
 * crosses (docs/remote-support-plan.md, section 6). Free of the DOM, so the
 * tests drive it against a real viewer handshake.
 *
 * It holds its own gate beside the one in the main process: no video is sealed
 * before `consent("allow")`, and a peer that leaves takes the keys and the
 * consent with it.
 */

import {
    SUPPORT_CHANNELS,
    SUPPORT_END_REASONS,
    SUPPORT_VIEW_ONLY,
    decodeSupportFrame,
    encodeSupportVideo,
    fragmentSupportMessage,
    supportControlMessageSchema,
    supportRelayMessageSchema,
    type SupportChannelId,
    type SupportClientMessage,
    type SupportControlMessage,
    type SupportEndReason,
    type SupportVideoChunk
} from "@polaris/core/support-protocol";
import {
    SUPPORT_HANDSHAKE_TAGS,
    SupportCodeGuard,
    readSupportHandshakeFrame,
    supportHandshakeFrame,
    type HostHandshake,
    type SupportCipher
} from "@polaris/chat-crypto/support-session";
import type { StreamConfig, StreamEvent, SupportDisplay } from "@/shared/support";

/** Above this much unsent, a video frame is not worth queueing: a newer picture is coming. */
export const SEND_QUEUE_BYTES = 1024 * 1024;

export interface WireSocket {
    send(data: string | Uint8Array): void;
    close(): void;
    readonly bufferedAmount: number;
}

export class HostWire {
    readonly #guard = new SupportCodeGuard();
    #cipher: SupportCipher | null = null;
    #pending: HostHandshake | null = null;
    #allowed = false;
    #control = false;
    #paused = false;
    #closed = false;
    #handshakes = 0;
    #displays: readonly SupportDisplay[] = [];
    /** Messages are handled and sent one at a time, so order is kept across awaits. */
    #in: Promise<unknown> = Promise.resolve();
    #out: Promise<unknown> = Promise.resolve();
    /** Set when a video frame was skipped: the next one sent has to stand alone. */
    needsKeyframe = true;

    constructor(
        private readonly config: StreamConfig,
        private readonly socket: WireSocket,
        private readonly emit: (event: StreamEvent) => void
    ) {}

    get sharing(): boolean {
        return this.#allowed && !this.#paused && !this.#closed && this.#cipher !== null;
    }

    opened(): void {
        const { name, os, version } = this.config;
        this.#text({ type: "hello", v: 1, name: name.slice(0, 120), os, version });
    }

    ping(): void {
        this.#text({ type: "ping" });
    }

    message(data: string | Uint8Array): Promise<unknown> {
        this.#in = this.#in.then(() => (typeof data === "string" ? this.#relay(data) : this.#frame(data))).catch(() => this.#fail("protocol"));
        return this.#in;
    }

    /** The socket closed; `reason` is what its close frame said, when the relay turned it away. */
    closed(reason = ""): void {
        if (this.#closed) return;
        this.#closed = true;
        this.#forget();
        this.emit({ type: "closed", reason: SUPPORT_END_REASONS.find((known) => known === reason) ?? "lost" });
    }

    consent(decision: "allow" | "deny", mode: "view" | "control" = "view"): void {
        if (this.#closed || !this.#cipher) return;
        this.#text({ type: "consent", decision, mode });
        if (decision !== "allow") return;
        this.#allowed = true;
        this.#control = mode === "control";
        this.needsKeyframe = true;
        void this.control({ type: "permissions", permissions: { ...SUPPORT_VIEW_ONLY, control: this.#control } });
        if (this.#displays.length) void this.control({ type: "displays", displays: [...this.#displays] });
    }

    setDisplays(displays: readonly SupportDisplay[]): void {
        this.#displays = displays;
        if (this.#allowed) void this.control({ type: "displays", displays: [...displays] });
    }

    pause(paused: boolean): void {
        this.#paused = paused;
        this.needsKeyframe = true;
        if (this.#allowed) void this.control({ type: "paused", paused });
    }

    control(message: SupportControlMessage): Promise<unknown> {
        return this.#seal(SUPPORT_CHANNELS.control, new TextEncoder().encode(JSON.stringify(message)));
    }

    /** One encoded chunk. False when it was not sent. */
    video(chunk: SupportVideoChunk): boolean {
        if (!this.sharing) return false;
        if ((this.needsKeyframe && !chunk.keyframe) || this.socket.bufferedAmount > SEND_QUEUE_BYTES) {
            this.needsKeyframe = true;
            return false;
        }
        this.needsKeyframe = false;
        void this.#seal(SUPPORT_CHANNELS.video, encodeSupportVideo(chunk));
        return true;
    }

    /** Say goodbye and close, as the main process asked. */
    end(reason: SupportEndReason): void {
        if (this.#closed) return;
        this.#text({ type: "bye", reason });
        this.#closed = true;
        this.#forget();
        this.socket.close();
    }

    /** Every frame handed to the socket, for the tests. */
    drained(): Promise<unknown> {
        return this.#out;
    }

    #forget(): void {
        this.#cipher = null;
        this.#pending = null;
        this.#allowed = false;
        this.#control = false;
        this.#paused = false;
        this.needsKeyframe = true;
    }

    #text(message: SupportClientMessage): void {
        if (!this.#closed) this.socket.send(JSON.stringify(message));
    }

    #seal(channel: SupportChannelId, message: Uint8Array): Promise<unknown> {
        const cipher = this.#cipher;
        if (!cipher) return this.#out;
        this.#out = this.#out
            .then(async () => {
                for (const fragment of fragmentSupportMessage(message)) {
                    const frame = await cipher.seal(channel, fragment.bytes, fragment.flags);
                    // Nothing sealed for a peer that has since left, or after a pause or an end.
                    if (this.#closed || this.#cipher !== cipher) return;
                    if (channel === SUPPORT_CHANNELS.video && !this.sharing) return;
                    this.socket.send(frame);
                }
            })
            .catch(() => this.#fail("protocol"));
        return this.#out;
    }

    #relay(raw: string): void {
        const parsed = supportRelayMessageSchema.safeParse(JSON.parse(raw));
        if (!parsed.success) return this.#fail("protocol");
        const message = parsed.data;
        if (message.type === "ready" && message.session !== this.config.session) return this.#fail("protocol");
        if (message.type === "peer") {
            // An end that dials again before its old socket is seen to close only "joins".
            const replaced = this.#cipher !== null;
            this.#forget();
            if (replaced || message.state === "left") this.emit({ type: "peer-left" });
        }
        if (message.type === "bye") {
            this.#closed = true;
            this.#forget();
            this.socket.close();
            this.emit({ type: "closed", reason: message.reason });
        }
    }

    async #frame(data: Uint8Array): Promise<void> {
        if (this.#closed) return;
        if (decodeSupportFrame(data).channel === SUPPORT_CHANNELS.handshake) return this.#handshake(data);
        if (!this.#cipher) return this.#fail("protocol");
        const opened = await this.#cipher.open(data);
        // Input only while control was allowed and the picture is not paused; clipboard
        // and files are not built, and whatever arrives there is dropped unread.
        if (opened.channel === SUPPORT_CHANNELS.input) {
            if (this.#control && this.sharing) this.emit({ type: "input", events: JSON.parse(new TextDecoder().decode(opened.payload)) });
            return;
        }
        if (opened.channel !== SUPPORT_CHANNELS.control) return;
        const parsed = supportControlMessageSchema.safeParse(JSON.parse(new TextDecoder().decode(opened.payload)));
        if (!parsed.success) return;
        const message = parsed.data;
        if (message.type === "keyframe") this.needsKeyframe = true;
        else if (message.type === "ping") void this.control({ type: "pong", t: message.t });
        else if (message.type === "display" && this.#allowed) this.emit({ type: "display", id: message.id });
        else if (message.type === "end") this.#relay(JSON.stringify({ type: "bye", reason: message.reason }));
    }

    async #handshake(data: Uint8Array): Promise<void> {
        // One proven peer per pairing: a second handshake would swap the keys under an allowed session.
        if (this.#cipher) return;
        const message = readSupportHandshakeFrame(data);
        const { secret, session, rendezvous, origin } = this.config;
        if (message[0] === SUPPORT_HANDSHAKE_TAGS.viewerHello) {
            if (!this.#guard.open) return this.#fail("confirm_failed");
            this.#pending = await this.#guard.answer(secret, { session, rendezvous, origin }, message);
            this.socket.send(supportHandshakeFrame(this.#pending.reply, this.#handshakes++));
            return;
        }
        const pending = this.#pending;
        this.#pending = null;
        if (!pending) return;
        try {
            this.#cipher = await pending.finish(message);
        } catch {
            if (!this.#guard.open) this.#fail("confirm_failed");
            return;
        }
        this.emit({ type: "authenticated" });
    }

    /** End it from here, and tell the main process, which did not ask for it. */
    #fail(reason: SupportEndReason): void {
        if (this.#closed) return;
        this.end(reason);
        this.emit({ type: "closed", reason });
    }
}
