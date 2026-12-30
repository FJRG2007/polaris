/**
 * End-to-end encryption for a remote-support session (docs/remote-support-plan.md,
 * section 6, attended handshake). The instance relays every byte and must not
 * be able to read or steer any of them, including while it is the one that
 * introduced the two ends.
 *
 * The handshake is three messages on the `handshake` channel:
 *
 *     viewer -> host   1 || X-Wing public key (1216) || SPAKE2 message (32)
 *     host -> viewer   2 || X-Wing encapsulation (1120) || SPAKE2 message (32) || host confirmation (32)
 *     viewer -> host   3 || viewer confirmation (32)
 *
 * - X-Wing (X25519 + ML-KEM-768, the same KEM as the hybrid envelope) gives a
 *   fresh shared secret that stays secret against a quantum adversary recording
 *   the session today.
 * - SPAKE2 (the desktop's own exchange, `spake2.ts`) keyed by the code's secret
 *   digits authenticates it: the instance never learns those digits, so in the
 *   middle it gets one online guess per handshake, and the host refuses a code
 *   after `SUPPORT_CODE_LIMITS.confirmFailures` hellos it answered that were
 *   never confirmed (`SupportCodeGuard`).
 * - Both secrets and the whole transcript (both public values, the session,
 *   the rendezvous digits and the instance's origin) go through HKDF-SHA256;
 *   each side proves it holds the same keys with an HMAC over the transcript
 *   before anything else is sent. A swapped public key, a replayed message from
 *   another session or another instance, or a wrong code all end the handshake.
 *
 * Every frame after it is AES-256-GCM with a key per direction and per epoch,
 * the 12-byte nonce being epoch(4) || counter(8) from the frame's header, and
 * the whole 16-byte header as additional data. A sender moves to the next epoch
 * (a key derived from the direction's base key) every 2^24 frames, 1 GiB or
 * hour; a receiver keeps a 64-frame replay window per epoch.
 *
 * Only WebCrypto, the X-Wing KEM and the SPAKE2 port; nothing here runs on a
 * server.
 */

import { Spake2 } from "./spake2";
import { XWing } from "@hpke/hybridkem-x-wing";
import { canonical, concat, owned } from "./bytes";
import {
    SUPPORT_CHANNELS,
    SUPPORT_CODE_LIMITS,
    SUPPORT_FLAGS,
    SUPPORT_HEADER_BYTES,
    SUPPORT_MAX_COUNTER,
    decodeSupportFrame,
    encodeSupportFrame,
    supportRendezvousSchema,
    supportSecretSchema,
    supportAccessKeySchema,
    type SupportChannelId
} from "@polaris/core/support-protocol";

const LABEL = "polaris/remote-support/v1";
const encoder = new TextEncoder();
const VIEWER_NAME = encoder.encode("polaris remote-support viewer");
const HOST_NAME = encoder.encode("polaris remote-support host");

export const SUPPORT_HANDSHAKE_TAGS = Object.freeze({
    viewerHello: 1,
    hostReply: 2,
    viewerConfirm: 3
});

const XWING_PUBLIC_BYTES = 1216;
const XWING_ENC_BYTES = 1120;
const SPAKE_BYTES = 32;
const MAC_BYTES = 32;
const KEY_BYTES = 32;
const TAG_BYTES = 16;

export const SUPPORT_HELLO_BYTES = 1 + XWING_PUBLIC_BYTES + SPAKE_BYTES;
export const SUPPORT_REPLY_BYTES = 1 + XWING_ENC_BYTES + SPAKE_BYTES + MAC_BYTES;
export const SUPPORT_CONFIRM_BYTES = 1 + MAC_BYTES;

/** When a sender moves to the next key. Any one of them is enough. */
export const SUPPORT_REKEY = Object.freeze({
    frames: 2 ** 24,
    bytes: 2 ** 30,
    ms: 60 * 60_000
});

/** How far back a receiver accepts a frame it has not seen yet. */
const REPLAY_WINDOW = 64n;

export type SupportHandshakeFailure = "malformed" | "confirm_failed" | "refused";

export class SupportHandshakeError extends Error {
    constructor(readonly reason: SupportHandshakeFailure) {
        super(
            reason === "confirm_failed"
                ? "The code did not match"
                : "The handshake could not be completed"
        );
        this.name = "SupportHandshakeError";
    }
}

export class SupportFrameRejected extends Error {
    constructor() {
        super("The frame could not be opened");
        this.name = "SupportFrameRejected";
    }
}

/** What the handshake is bound to, the same on both ends. */
export interface SupportBinding {
    /** The session id the relay named in `ready`. */
    readonly session: string;
    /** The code's first four digits, the ones the instance knows. */
    readonly rendezvous: string;
    /** The instance's origin, e.g. `https://polaris.example`. */
    readonly origin: string;
}

/** Fixed randomness, for known-answer tests only. */
export interface SupportTestRandom {
    readonly spake?: Uint8Array;
    /** The viewer's X-Wing key pair, from 32 bytes. */
    readonly kemSeed?: Uint8Array;
    /** The host's X-Wing encapsulation randomness, 64 bytes. */
    readonly ekm?: Uint8Array;
}

function checkBinding(secret: string, binding: SupportBinding): void {
    // The five secret digits of a one-time code, or a computer's access key.
    if (!supportAccessKeySchema.safeParse(secret).success) supportSecretSchema.parse(secret);
    supportRendezvousSchema.parse(binding.rendezvous);
    if (!binding.session || binding.session.length > 64)
        throw new RangeError("A support session names its id");
    if (!/^https?:\/\/[^\s/]+$/.test(binding.origin))
        throw new RangeError("A support session names the instance's origin");
}

function password(secret: string, binding: SupportBinding): Uint8Array {
    return canonical(`${LABEL}/pake`, secret, binding.rendezvous, binding.session, binding.origin);
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", owned(data)));
}

async function hkdf(
    ikm: Uint8Array,
    salt: Uint8Array,
    info: Uint8Array,
    bytes: number
): Promise<Uint8Array> {
    const key = await crypto.subtle.importKey("raw", owned(ikm), "HKDF", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
        { name: "HKDF", hash: "SHA-256", salt: owned(salt), info: owned(info) },
        key,
        bytes * 8
    );
    return new Uint8Array(bits);
}

/** The keys one handshake yields, as raw bytes. Exported for the known-answer tests. */
export interface SupportKeyMaterial {
    readonly hostConfirm: Uint8Array;
    readonly viewerConfirm: Uint8Array;
    readonly hostToViewer: Uint8Array;
    readonly viewerToHost: Uint8Array;
}

/** HKDF-SHA256 over both shared secrets, salted with the transcript hash. */
export async function deriveSupportKeys(
    kemSecret: Uint8Array,
    pakeKey: Uint8Array,
    transcript: Uint8Array
): Promise<SupportKeyMaterial> {
    const ikm = concat(kemSecret, pakeKey);
    const expand = (purpose: string) => hkdf(ikm, transcript, canonical(LABEL, purpose), KEY_BYTES);
    const [hostConfirm, viewerConfirm, hostToViewer, viewerToHost] = await Promise.all([
        expand("confirm host"),
        expand("confirm viewer"),
        expand("traffic host to viewer"),
        expand("traffic viewer to host")
    ]);
    return { hostConfirm, viewerConfirm, hostToViewer, viewerToHost };
}

/** One direction's key for one epoch, as raw bytes. Exported for the known-answer tests. */
export function epochKeyBytes(base: Uint8Array, epoch: number): Promise<Uint8Array> {
    return hkdf(base, new Uint8Array(0), canonical(LABEL, "epoch", epoch), KEY_BYTES);
}

async function transcriptHash(
    binding: SupportBinding,
    kemPublic: Uint8Array,
    viewerSpake: Uint8Array,
    enc: Uint8Array,
    hostSpake: Uint8Array
): Promise<Uint8Array> {
    return sha256(
        canonical(
            `${LABEL}/transcript`,
            binding.session,
            binding.rendezvous,
            binding.origin,
            kemPublic,
            viewerSpake,
            enc,
            hostSpake
        )
    );
}

async function mac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
    const hmacKey = await crypto.subtle.importKey(
        "raw",
        owned(key),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
    );
    return new Uint8Array(await crypto.subtle.sign("HMAC", hmacKey, owned(data)));
}

/** Constant-time through WebCrypto's own verify. */
async function macMatches(key: Uint8Array, data: Uint8Array, tag: Uint8Array): Promise<boolean> {
    const hmacKey = await crypto.subtle.importKey(
        "raw",
        owned(key),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["verify"]
    );
    return crypto.subtle.verify("HMAC", hmacKey, owned(tag), owned(data));
}

function nonceOf(epoch: number, counter: number): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(new ArrayBuffer(12));
    const view = new DataView(out.buffer);
    view.setUint32(0, epoch);
    view.setBigUint64(4, BigInt(counter));
    return out;
}

async function aesKey(raw: Uint8Array, usage: KeyUsage): Promise<CryptoKey> {
    return crypto.subtle.importKey("raw", owned(raw), { name: "AES-GCM" }, false, [usage]);
}

export interface OpenedSupportFrame {
    readonly channel: SupportChannelId;
    readonly flags: number;
    readonly payload: Uint8Array;
}

interface ReceiveEpoch {
    readonly key: CryptoKey;
    highest: number;
    /** Bit n set: counter `highest - n` was seen. */
    seen: bigint;
}

/**
 * Both directions of an established session. `seal` and `open` are safe to
 * call concurrently; each frame is independent.
 */
export class SupportCipher {
    private sendEpoch = 0;
    private sendKey: Promise<CryptoKey>;
    private sendCounter = 0;
    private sendBytes = 0;
    private sendSince: number;
    private readonly receive = new Map<number, Promise<ReceiveEpoch>>();
    private receiveEpoch = 0;

    constructor(
        private readonly sendBase: Uint8Array,
        private readonly receiveBase: Uint8Array,
        private readonly now: () => number = Date.now
    ) {
        this.sendSince = now();
        this.sendKey = epochKeyBytes(sendBase, 0).then((raw) => aesKey(raw, "encrypt"));
    }

    /** The epoch the next sealed frame uses. */
    get epoch(): number {
        return this.sendEpoch;
    }

    private rotateIfDue(): void {
        const due =
            this.sendCounter >= SUPPORT_REKEY.frames ||
            this.sendBytes >= SUPPORT_REKEY.bytes ||
            this.now() - this.sendSince >= SUPPORT_REKEY.ms;
        if (!due) return;
        if (this.sendEpoch >= 0xffffffff)
            throw new RangeError("This session has used every key it can");
        this.sendEpoch += 1;
        this.sendCounter = 0;
        this.sendBytes = 0;
        this.sendSince = this.now();
        this.sendKey = epochKeyBytes(this.sendBase, this.sendEpoch).then((raw) =>
            aesKey(raw, "encrypt")
        );
    }

    /** One encrypted frame on `channel`. `flags` mark fragments; a whole message is FIRST | LAST. */
    async seal(
        channel: SupportChannelId,
        plaintext: Uint8Array,
        flags: number = SUPPORT_FLAGS.first | SUPPORT_FLAGS.last
    ): Promise<Uint8Array> {
        if (channel === SUPPORT_CHANNELS.handshake)
            throw new RangeError("Handshake frames are not encrypted");
        this.rotateIfDue();
        const epoch = this.sendEpoch;
        const counter = this.sendCounter;
        if (counter > SUPPORT_MAX_COUNTER) throw new RangeError("The counter is exhausted");
        this.sendCounter += 1;
        this.sendBytes += plaintext.length;
        const key = this.sendKey;
        // Reserve the header with an empty payload, then fill the ciphertext in.
        const header = encodeSupportFrame({ channel, flags, epoch, counter }, new Uint8Array(0));
        const sealed = await crypto.subtle.encrypt(
            {
                name: "AES-GCM",
                iv: nonceOf(epoch, counter),
                additionalData: owned(header),
                tagLength: TAG_BYTES * 8
            },
            await key,
            owned(plaintext)
        );
        return encodeSupportFrame({ channel, flags, epoch, counter }, new Uint8Array(sealed));
    }

    private epochState(epoch: number): Promise<ReceiveEpoch> {
        let state = this.receive.get(epoch);
        if (!state) {
            state = epochKeyBytes(this.receiveBase, epoch)
                .then((raw) => aesKey(raw, "decrypt"))
                .then((key) => ({ key, highest: -1, seen: 0n }));
            this.receive.set(epoch, state);
        }
        return state;
    }

    /** Open one frame from the peer; throws `SupportFrameRejected` for anything forged, replayed or out of window. */
    async open(frame: Uint8Array): Promise<OpenedSupportFrame> {
        let decoded;
        try {
            decoded = decodeSupportFrame(frame);
        } catch {
            throw new SupportFrameRejected();
        }
        const { channel, flags, epoch, counter, header, payload } = decoded;
        if (channel === SUPPORT_CHANNELS.handshake || payload.length < TAG_BYTES)
            throw new SupportFrameRejected();
        // The previous epoch stays readable for frames still in flight; nothing older, nothing further ahead than the next.
        if (epoch < this.receiveEpoch - 1 || epoch > this.receiveEpoch + 1)
            throw new SupportFrameRejected();
        const state = await this.epochState(epoch);
        if (state.highest >= 0 && counter <= state.highest) {
            const back = BigInt(state.highest - counter);
            if (back >= REPLAY_WINDOW || ((state.seen >> back) & 1n) === 1n)
                throw new SupportFrameRejected();
        }
        let opened: ArrayBuffer;
        try {
            opened = await crypto.subtle.decrypt(
                {
                    name: "AES-GCM",
                    iv: nonceOf(epoch, counter),
                    additionalData: owned(header),
                    tagLength: TAG_BYTES * 8
                },
                state.key,
                owned(payload)
            );
        } catch {
            throw new SupportFrameRejected();
        }
        // Recorded only once authentic, so a forged frame cannot burn a counter. Checked again: another
        // frame with the same counter may have been opened while this one was decrypting.
        if (counter > state.highest) {
            const shift = state.highest < 0 ? REPLAY_WINDOW : BigInt(counter - state.highest);
            state.seen =
                shift >= REPLAY_WINDOW
                    ? 1n
                    : ((state.seen << shift) | 1n) & ((1n << REPLAY_WINDOW) - 1n);
            state.highest = counter;
        } else {
            const back = BigInt(state.highest - counter);
            if (back >= REPLAY_WINDOW || ((state.seen >> back) & 1n) === 1n)
                throw new SupportFrameRejected();
            state.seen |= 1n << back;
        }
        if (epoch > this.receiveEpoch) {
            this.receiveEpoch = epoch;
            for (const old of [...this.receive.keys()])
                if (old < epoch - 1) this.receive.delete(old);
        }
        return { channel, flags, payload: new Uint8Array(opened) };
    }
}

function expectTag(message: Uint8Array, tag: number, length: number): void {
    if (message.length !== length || message[0] !== tag)
        throw new SupportHandshakeError("malformed");
}

export interface ViewerHandshake {
    /** The first handshake message, for the host. */
    readonly hello: Uint8Array;
    /** Check the host's reply; on success the confirmation to send back and the session's cipher. */
    finish(
        reply: Uint8Array
    ): Promise<{ readonly confirm: Uint8Array; readonly cipher: SupportCipher }>;
}

/** The helping side starts: it typed the code, so it knows the secret digits too. */
export async function beginViewerHandshake(
    secret: string,
    binding: SupportBinding,
    random: SupportTestRandom = {}
): Promise<ViewerHandshake> {
    checkBinding(secret, binding);
    const kem = new XWing();
    const pair = random.kemSeed
        ? await kem.deriveKeyPair(owned(random.kemSeed))
        : await kem.generateKeyPair();
    const kemPublic = new Uint8Array(await kem.serializePublicKey(pair.publicKey));
    const spake = new Spake2(
        "alice",
        VIEWER_NAME,
        HOST_NAME,
        password(secret, binding),
        random.spake
    );
    const hello = concat(
        Uint8Array.of(SUPPORT_HANDSHAKE_TAGS.viewerHello),
        kemPublic,
        spake.message
    );
    let used = false;
    return {
        hello,
        async finish(reply) {
            if (used) throw new SupportHandshakeError("malformed");
            used = true;
            expectTag(reply, SUPPORT_HANDSHAKE_TAGS.hostReply, SUPPORT_REPLY_BYTES);
            const enc = reply.subarray(1, 1 + XWING_ENC_BYTES);
            const hostSpake = reply.subarray(
                1 + XWING_ENC_BYTES,
                1 + XWING_ENC_BYTES + SPAKE_BYTES
            );
            const hostConfirm = reply.subarray(1 + XWING_ENC_BYTES + SPAKE_BYTES);
            let kemSecret: Uint8Array;
            let pakeKey: Uint8Array;
            try {
                kemSecret = new Uint8Array(
                    await kem.decap({ enc: owned(enc), recipientKey: pair.privateKey })
                );
                pakeKey = spake.finish(hostSpake);
            } catch {
                throw new SupportHandshakeError("malformed");
            }
            const transcript = await transcriptHash(
                binding,
                kemPublic,
                spake.message,
                enc,
                hostSpake
            );
            const keys = await deriveSupportKeys(kemSecret, pakeKey, transcript);
            if (!(await macMatches(keys.hostConfirm, transcript, hostConfirm)))
                throw new SupportHandshakeError("confirm_failed");
            const confirm = concat(
                Uint8Array.of(SUPPORT_HANDSHAKE_TAGS.viewerConfirm),
                await mac(keys.viewerConfirm, transcript)
            );
            return { confirm, cipher: new SupportCipher(keys.viewerToHost, keys.hostToViewer) };
        }
    };
}

export interface HostHandshake {
    /** The reply for the viewer. */
    readonly reply: Uint8Array;
    /** Check the viewer's confirmation; on success the session's cipher. */
    finish(confirm: Uint8Array): Promise<SupportCipher>;
}

/** The helped side answers the viewer's hello with the secret digits it showed. */
export async function answerViewerHandshake(
    secret: string,
    binding: SupportBinding,
    hello: Uint8Array,
    random: SupportTestRandom = {}
): Promise<HostHandshake> {
    checkBinding(secret, binding);
    expectTag(hello, SUPPORT_HANDSHAKE_TAGS.viewerHello, SUPPORT_HELLO_BYTES);
    const kemPublic = hello.subarray(1, 1 + XWING_PUBLIC_BYTES);
    const viewerSpake = hello.subarray(1 + XWING_PUBLIC_BYTES);
    const kem = new XWing();
    const spake = new Spake2(
        "bob",
        HOST_NAME,
        VIEWER_NAME,
        password(secret, binding),
        random.spake
    );
    let kemSecret: Uint8Array;
    let enc: Uint8Array;
    let pakeKey: Uint8Array;
    try {
        const recipientPublicKey = await kem.deserializePublicKey(owned(kemPublic));
        const encapsulated = await kem.encap(
            random.ekm ? { recipientPublicKey, ekm: owned(random.ekm) } : { recipientPublicKey }
        );
        kemSecret = new Uint8Array(encapsulated.sharedSecret);
        enc = new Uint8Array(encapsulated.enc);
        pakeKey = spake.finish(viewerSpake);
    } catch {
        throw new SupportHandshakeError("malformed");
    }
    const transcript = await transcriptHash(binding, kemPublic, viewerSpake, enc, spake.message);
    const keys = await deriveSupportKeys(kemSecret, pakeKey, transcript);
    const reply = concat(
        Uint8Array.of(SUPPORT_HANDSHAKE_TAGS.hostReply),
        enc,
        spake.message,
        await mac(keys.hostConfirm, transcript)
    );
    let used = false;
    return {
        reply,
        async finish(confirm) {
            if (used) throw new SupportHandshakeError("malformed");
            used = true;
            expectTag(confirm, SUPPORT_HANDSHAKE_TAGS.viewerConfirm, SUPPORT_CONFIRM_BYTES);
            if (!(await macMatches(keys.viewerConfirm, transcript, confirm.subarray(1))))
                throw new SupportHandshakeError("confirm_failed");
            return new SupportCipher(keys.hostToViewer, keys.viewerToHost);
        }
    };
}

/**
 * The host's own count of failed confirmations on the code it shows. It is
 * kept on the host, not trusted to the instance: an instance trying codes in
 * the middle is exactly who would not report its own failures.
 */
export class SupportCodeGuard {
    private failures = 0;

    constructor(private readonly limit: number = SUPPORT_CODE_LIMITS.confirmFailures) {}

    /** Whether the code may still be tried. */
    get open(): boolean {
        return this.failures < this.limit;
    }

    /**
     * Answer one hello under the guard. The reply already carries the host's
     * confirmation, which lets whoever sent the hello check a guess offline, so
     * every answered hello counts as a failure until its own confirmation
     * proves the code; a refused code throws `refused` without answering.
     */
    async answer(
        secret: string,
        binding: SupportBinding,
        hello: Uint8Array,
        random: SupportTestRandom = {}
    ): Promise<HostHandshake> {
        if (!this.open) throw new SupportHandshakeError("refused");
        const handshake = await answerViewerHandshake(secret, binding, hello, random);
        this.failures += 1;
        return {
            reply: handshake.reply,
            finish: async (confirm) => {
                const cipher = await handshake.finish(confirm);
                this.failures -= 1;
                return cipher;
            }
        };
    }
}

/** Bytes of a handshake message carried as one frame on the `handshake` channel. */
export function supportHandshakeFrame(message: Uint8Array, counter: number): Uint8Array {
    return encodeSupportFrame(
        {
            channel: SUPPORT_CHANNELS.handshake,
            flags: SUPPORT_FLAGS.first | SUPPORT_FLAGS.last,
            epoch: 0,
            counter
        },
        message
    );
}

/** The handshake message inside a frame; throws `malformed` when it is not one. */
export function readSupportHandshakeFrame(frame: Uint8Array): Uint8Array {
    if (frame.length <= SUPPORT_HEADER_BYTES) throw new SupportHandshakeError("malformed");
    try {
        const decoded = decodeSupportFrame(frame);
        if (decoded.channel !== SUPPORT_CHANNELS.handshake)
            throw new SupportHandshakeError("malformed");
        return decoded.payload;
    } catch {
        throw new SupportHandshakeError("malformed");
    }
}
