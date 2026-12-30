/**
 * The remote-support wire format (docs/remote-support-plan.md, section 6):
 * what a helped computer (the host) and the person helping (the viewer) say to
 * each other through the instance's relay, and what the relay itself may read.
 *
 * Two kinds of WebSocket frame travel on `SUPPORT_SOCKET_PATH`:
 *
 * - **Text frames** are the relay's own control messages (hello, consent, bye,
 *   signal, ping), JSON validated on arrival by the schemas below.
 * - **Binary frames** are session frames: a fixed 16-byte header the relay may
 *   read, then a payload it never can. The header is the AEAD's additional data
 *   (support-session in `@polaris/chat-crypto`), so a relay that changes a byte
 *   of it breaks the frame instead of steering it.
 *
 *     header = version(1) || channel(1) || flags(1) || reserved(1)=0 || epoch(4) || counter(8)
 *
 * The channel is visible on purpose: it is what lets the relay drop video
 * before input when a link is slow, without reading either.
 *
 * Pure and client-safe: the desktop host, the browser viewer, the relay's tests
 * and the server all read this one definition.
 */

import { z } from "zod";

export const SUPPORT_PROTOCOL_VERSION = 1;

/** Where both ends dial, under the edge prefix the sidecar already serves. */
export const SUPPORT_SOCKET_PATH = "/api/deploy/ws/support";

/** The session channels, by id. `handshake` is the only one sent before keys exist. */
export const SUPPORT_CHANNELS = Object.freeze({
    handshake: 0,
    video: 1,
    cursor: 2,
    input: 3,
    control: 4,
    clipboard: 5,
    file: 6,
    audio: 7,
    chat: 8
});

export type SupportChannel = keyof typeof SUPPORT_CHANNELS;
export type SupportChannelId = (typeof SUPPORT_CHANNELS)[SupportChannel];

const CHANNEL_IDS = new Set<number>(Object.values(SUPPORT_CHANNELS));

/**
 * The order a slow link keeps them in, first kept first: a late keystroke is a
 * wrong one, a late video frame is only an old picture.
 */
export const SUPPORT_CHANNEL_PRIORITY: readonly SupportChannel[] = Object.freeze([
    "handshake",
    "input",
    "control",
    "chat",
    "clipboard",
    "file",
    "cursor",
    "audio",
    "video"
]);

/** Channels whose frames may be dropped under backpressure: the next one replaces them. */
export const SUPPORT_DROPPABLE_CHANNELS: ReadonlySet<number> = new Set([
    SUPPORT_CHANNELS.video,
    SUPPORT_CHANNELS.cursor,
    SUPPORT_CHANNELS.audio
]);

/** Header flags. A message larger than one frame is sent as fragments, FIRST to LAST. */
export const SUPPORT_FLAGS = Object.freeze({
    first: 0x01,
    last: 0x02
});

const KNOWN_FLAGS = SUPPORT_FLAGS.first | SUPPORT_FLAGS.last;

export const SUPPORT_HEADER_BYTES = 16;
/** The largest binary frame either side may send; the relay closes a socket that sends more. */
export const SUPPORT_FRAME_BYTES = 256 * 1024;
/** The largest counter: 2^53 - 1 keeps it exact as a JS number and is never reached in practice. */
export const SUPPORT_MAX_COUNTER = Number.MAX_SAFE_INTEGER;

export class SupportFrameError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SupportFrameError";
    }
}

export interface SupportFrameHeader {
    readonly channel: SupportChannelId;
    readonly flags: number;
    readonly epoch: number;
    readonly counter: number;
}

export interface SupportFrame extends SupportFrameHeader {
    readonly header: Uint8Array;
    readonly payload: Uint8Array;
}

/** The 16 header bytes of a frame. Throws on a value the format cannot carry. */
export function encodeSupportHeader(header: SupportFrameHeader): Uint8Array {
    if (!CHANNEL_IDS.has(header.channel)) throw new SupportFrameError("Unknown channel");
    if (!Number.isInteger(header.flags) || (header.flags & ~KNOWN_FLAGS) !== 0)
        throw new SupportFrameError("Unknown flags");
    if (!Number.isInteger(header.epoch) || header.epoch < 0 || header.epoch > 0xffffffff)
        throw new SupportFrameError("The epoch is an unsigned 32-bit integer");
    if (
        !Number.isInteger(header.counter) ||
        header.counter < 0 ||
        header.counter > SUPPORT_MAX_COUNTER
    )
        throw new SupportFrameError("The counter is out of range");
    const out = new Uint8Array(SUPPORT_HEADER_BYTES);
    const view = new DataView(out.buffer);
    out[0] = SUPPORT_PROTOCOL_VERSION;
    out[1] = header.channel;
    out[2] = header.flags;
    out[3] = 0;
    view.setUint32(4, header.epoch);
    view.setBigUint64(8, BigInt(header.counter));
    return out;
}

/** A whole frame: header then payload. */
export function encodeSupportFrame(header: SupportFrameHeader, payload: Uint8Array): Uint8Array {
    if (SUPPORT_HEADER_BYTES + payload.length > SUPPORT_FRAME_BYTES)
        throw new SupportFrameError("The frame is too large");
    const out = new Uint8Array(SUPPORT_HEADER_BYTES + payload.length);
    out.set(encodeSupportHeader(header), 0);
    out.set(payload, SUPPORT_HEADER_BYTES);
    return out;
}

/** Read a frame, refusing anything this version did not write. */
export function decodeSupportFrame(bytes: Uint8Array): SupportFrame {
    if (bytes.length < SUPPORT_HEADER_BYTES)
        throw new SupportFrameError("The frame is shorter than its header");
    if (bytes.length > SUPPORT_FRAME_BYTES) throw new SupportFrameError("The frame is too large");
    if (bytes[0] !== SUPPORT_PROTOCOL_VERSION)
        throw new SupportFrameError("Unknown protocol version");
    const channel = bytes[1]!;
    if (!CHANNEL_IDS.has(channel)) throw new SupportFrameError("Unknown channel");
    const flags = bytes[2]!;
    if ((flags & ~KNOWN_FLAGS) !== 0) throw new SupportFrameError("Unknown flags");
    if (bytes[3] !== 0) throw new SupportFrameError("The reserved byte is not zero");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const epoch = view.getUint32(4);
    const counter = view.getBigUint64(8);
    if (counter > BigInt(SUPPORT_MAX_COUNTER))
        throw new SupportFrameError("The counter is out of range");
    return {
        channel: channel as SupportChannelId,
        flags,
        epoch,
        counter: Number(counter),
        header: bytes.subarray(0, SUPPORT_HEADER_BYTES),
        payload: bytes.subarray(SUPPORT_HEADER_BYTES)
    };
}

// --- The one-time code ------------------------------------------------------

/**
 * A support code is nine digits, read aloud as `123 456 789`. The first four
 * are the rendezvous: the instance hands them out (unique among live codes) and
 * finds the session by them. The last five are the secret: drawn on the device
 * that shows the code, typed on the other one, and never sent to the instance.
 * They are the SPAKE2 password, so an instance in the middle gets one online
 * guess per handshake, and the host gives up on a code after
 * `SUPPORT_CODE_LIMITS.confirmFailures` failed ones.
 */
export const SUPPORT_CODE_LIMITS = Object.freeze({
    rendezvousDigits: 4,
    secretDigits: 5,
    /** How long a code can be redeemed for. */
    ttlMs: 10 * 60_000,
    /** Redemptions of one code, right or wrong, before it is dead. */
    attempts: 5,
    /** Hellos the host answers on one code without a valid confirmation before refusing it. */
    confirmFailures: 3
});

const RENDEZVOUS = new RegExp(`^\\d{${SUPPORT_CODE_LIMITS.rendezvousDigits}}$`);
const SECRET = new RegExp(`^\\d{${SUPPORT_CODE_LIMITS.secretDigits}}$`);
/** The whole code a person reads or types: nine digits, shown in threes. Installed apps generate it. */
export const SUPPORT_CODE_DIGITS =
    SUPPORT_CODE_LIMITS.rendezvousDigits + SUPPORT_CODE_LIMITS.secretDigits;
export const SUPPORT_CODE_GROUP = 3;

export const supportRendezvousSchema = z.string().regex(RENDEZVOUS);
export const supportSecretSchema = z.string().regex(SECRET);

export interface SupportCode {
    readonly rendezvous: string;
    readonly secret: string;
}

/** `123 456 789`: three groups of three, the way it is read aloud. */
export function formatSupportCode(code: SupportCode): string {
    const digits = `${code.rendezvous}${code.secret}`;
    if (digits.length !== SUPPORT_CODE_DIGITS || !/^\d+$/.test(digits))
        throw new RangeError("Not a support code");
    return digits.match(new RegExp(`.{1,${SUPPORT_CODE_GROUP}}`, "g"))!.join(" ");
}

/** What somebody typed, with spaces and dashes forgiven; null when it is not nine digits. */
export function parseSupportCode(typed: string): SupportCode | null {
    const digits = typed.replace(/[\s-]/g, "");
    if (digits.length !== SUPPORT_CODE_DIGITS || !/^\d+$/.test(digits)) return null;
    return {
        rendezvous: digits.slice(0, SUPPORT_CODE_LIMITS.rendezvousDigits),
        secret: digits.slice(SUPPORT_CODE_LIMITS.rendezvousDigits)
    };
}

/** `count` uniformly random decimal digits from the platform CSPRNG (rejection sampling, no modulo bias). */
export function randomDigits(count: number): string {
    let out = "";
    while (out.length < count) {
        const bytes = crypto.getRandomValues(new Uint8Array(count * 2));
        for (const byte of bytes) {
            if (byte >= 250) continue;
            out += String(byte % 10);
            if (out.length === count) break;
        }
    }
    return out;
}

/** The secret half of a new code, drawn on the device that will show it. */
export function newSupportSecret(): string {
    return randomDigits(SUPPORT_CODE_LIMITS.secretDigits);
}

// --- Guests ---------------------------------------------------------------------

/**
 * Somebody being helped who has no account: a random id with the version nibble
 * of a UUID set to 8, which no account id has, so both the relay's checks and the
 * server's can tell it apart without a column of its own.
 */
export function newSupportGuestId(): string {
    const id = crypto.randomUUID();
    return `${id.slice(0, 14)}8${id.slice(15)}`;
}

export function isSupportGuestId(id: string | null | undefined): boolean {
    return typeof id === "string" && id.length === 36 && id[14] === "8";
}

// --- The relay's control messages (text frames) -------------------------------

export const SUPPORT_ROLES = ["host", "viewer"] as const;
export type SupportRole = (typeof SUPPORT_ROLES)[number];

export const SUPPORT_MODES = ["view", "control"] as const;
export type SupportMode = (typeof SUPPORT_MODES)[number];

/** Why a session ended, as either end or the relay says it. */
export const SUPPORT_END_REASONS = [
    "stopped",
    "denied",
    "confirm_failed",
    "peer_left",
    "expired",
    "revoked",
    "flood",
    "slow",
    "busy",
    "protocol",
    "unauthorized",
    "disabled",
    "elsewhere",
    "shutdown"
] as const;
export type SupportEndReason = (typeof SUPPORT_END_REASONS)[number];

const reported = z.string().trim().min(1).max(120).optional();

/** Opaque ICE/SDP for the direct path, base64; the relay only carries it. */
const SIGNAL_CHARS = 64 * 1024;

export const supportClientMessageSchema = z.discriminatedUnion("type", [
    z.object({
        type: z.literal("hello"),
        v: z.literal(SUPPORT_PROTOCOL_VERSION),
        name: reported,
        os: reported,
        version: reported
    }),
    z.object({
        type: z.literal("consent"),
        decision: z.enum(["allow", "deny"]),
        mode: z.enum(SUPPORT_MODES)
    }),
    z.object({
        type: z.literal("signal"),
        data: z
            .string()
            .min(1)
            .max(SIGNAL_CHARS)
            .regex(/^[A-Za-z0-9+/=_-]+$/)
    }),
    z.object({ type: z.literal("bye"), reason: z.enum(SUPPORT_END_REASONS) }),
    z.object({ type: z.literal("ping") })
]);
export type SupportClientMessage = z.infer<typeof supportClientMessageSchema>;

export const supportRelayMessageSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("ready"), session: z.string().uuid(), role: z.enum(SUPPORT_ROLES) }),
    z.object({
        type: z.literal("peer"),
        state: z.enum(["joined", "left"]),
        name: reported,
        os: reported
    }),
    z.object({
        type: z.literal("consent"),
        decision: z.enum(["allow", "deny"]),
        mode: z.enum(SUPPORT_MODES)
    }),
    z.object({ type: z.literal("signal"), data: z.string().min(1).max(SIGNAL_CHARS) }),
    z.object({ type: z.literal("bye"), reason: z.enum(SUPPORT_END_REASONS) }),
    z.object({ type: z.literal("pong") })
]);
export type SupportRelayMessage = z.infer<typeof supportRelayMessageSchema>;

// --- In-session control messages (channel `control`, encrypted) ----------------

const displayId = z.string().min(1).max(64);

export const supportPermissionsSchema = z.object({
    view: z.boolean(),
    control: z.boolean(),
    clipboard: z.boolean(),
    files: z.boolean(),
    audio: z.boolean()
});
export type SupportPermissions = z.infer<typeof supportPermissionsSchema>;

/** Nothing but the picture: what a session starts with until the host grants more. */
export const SUPPORT_VIEW_ONLY: SupportPermissions = Object.freeze({
    view: true,
    control: false,
    clipboard: false,
    files: false,
    audio: false
});

export const supportControlMessageSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("permissions"), permissions: supportPermissionsSchema }),
    z.object({ type: z.literal("keyframe"), display: displayId }),
    z.object({
        type: z.literal("qos"),
        rttMs: z.number().int().min(0).max(60_000),
        lossPercent: z.number().min(0).max(100),
        decodeMs: z.number().min(0).max(10_000),
        queued: z.number().int().min(0).max(10_000)
    }),
    z.object({ type: z.literal("ping"), t: z.number().int().min(0) }),
    z.object({ type: z.literal("pong"), t: z.number().int().min(0) }),
    z.object({
        type: z.literal("displays"),
        displays: z
            .array(
                z.object({
                    id: displayId,
                    name: z.string().max(120),
                    width: z.number().int().min(1).max(16_384),
                    height: z.number().int().min(1).max(16_384),
                    primary: z.boolean()
                })
            )
            .max(16)
    }),
    z.object({ type: z.literal("display"), id: displayId }),
    // What the frames on the `video` channel are, sent before the first of them
    // and again whenever it changes (another display, another size).
    z.object({
        type: z.literal("video-format"),
        display: displayId,
        codec: z.string().min(1).max(40),
        width: z.number().int().min(1).max(16_384),
        height: z.number().int().min(1).max(16_384)
    }),
    // The helped person paused or resumed the picture.
    z.object({ type: z.literal("paused"), paused: z.boolean() }),
    z.object({ type: z.literal("end"), reason: z.enum(SUPPORT_END_REASONS) })
]);
export type SupportControlMessage = z.infer<typeof supportControlMessageSchema>;

// --- In-session input (channel `input`, encrypted) ------------------------------

/** Events in one input message: a burst of pointer moves, never a flood. */
export const SUPPORT_INPUT_BATCH = 64;

const unit = z.number().finite().min(0).max(1);
const notches = z.number().int().min(-20).max(20);

/**
 * The controller's input, as the controlled computer types it: pointer
 * positions as fractions of the shared screen, keys by their place on the
 * keyboard (`KeyboardEvent.code`) so the controller's layout does not matter.
 * The desktop app checks every event again before typing it.
 */
export const supportInputEventSchema = z.discriminatedUnion("t", [
    z.object({ t: z.literal("move"), x: unit, y: unit }).strict(),
    z
        .object({
            t: z.literal("button"),
            b: z.union([z.literal(0), z.literal(1), z.literal(2)]),
            down: z.boolean()
        })
        .strict(),
    // A wheel event that turns neither way is refused as a batch by the desktop app; senders leave it out.
    z.object({ t: z.literal("wheel"), dx: notches, dy: notches }).strict(),
    z
        .object({
            t: z.literal("key"),
            code: z.string().regex(/^[A-Za-z0-9]{1,24}$/),
            down: z.boolean()
        })
        .strict()
]);
export type SupportInputEvent = z.infer<typeof supportInputEventSchema>;

export const supportInputBatchSchema = z
    .array(supportInputEventSchema)
    .min(1)
    .max(SUPPORT_INPUT_BATCH);

/** Why a socket closed, when its close frame carries a reason this version knows. */
export function readSupportEndReason(value: unknown): SupportEndReason | null {
    return SUPPORT_END_REASONS.find((reason) => reason === value) ?? null;
}

export type SupportPointerButton = Extract<SupportInputEvent, { t: "button" }>["b"];

/** A `PointerEvent.button` the controlled computer can press; null for the others. */
export function supportPointerButton(value: number): SupportPointerButton | null {
    return value === 0 || value === 1 || value === 2 ? value : null;
}

/** A key press as the controlled computer types it: by its place, so the layout never matters. */
export function supportKey(code: string): string | null {
    return /^[A-Za-z0-9]{1,24}$/.test(code) ? code : null;
}

/** Wheel movement in notches, from a wheel event's pixels or lines; zero when it is too small to count. */
export function supportWheelNotches(delta: number, mode: number): number {
    const lines = mode === 1 ? delta : mode === 2 ? delta * 3 : delta / 40;
    const turned = Math.trunc(lines / 3);
    return Math.max(
        -20,
        Math.min(20, turned === 0 && Math.abs(lines) >= 1 ? Math.sign(lines) : turned)
    );
}

export interface SupportInputQueue {
    move(x: number, y: number): void;
    wheel(dx: number, dy: number): void;
    button(b: SupportPointerButton, down: boolean): void;
    key(code: string, down: boolean, repeat?: boolean): void;
    /** Let go of the pointer buttons still held. */
    releaseButtons(): void;
    /** Send what is waiting and let go of everything held, now. */
    release(): void;
}

/** Events sent without waiting for the next frame. */
const INPUT_QUEUE = 32;

/** Keys worth sending again while held; the controlled computer repeats no key by itself. */
function repeats(code: string): boolean {
    return code.startsWith("Arrow") || code === "Backspace" || code === "Delete";
}

/**
 * A controller's pointer and keys as one batch per frame. Only the latest
 * position of a burst is kept, and a button or key goes up only when it went
 * down here. `nextFrame` runs a callback on the next frame and returns its cancel.
 */
export function createSupportInputQueue(
    send: (events: readonly SupportInputEvent[]) => void,
    nextFrame: (run: () => void) => () => void
): SupportInputQueue {
    const events: SupportInputEvent[] = [];
    const buttons = new Set<SupportPointerButton>();
    const keys = new Set<string>();
    let cancel: (() => void) | null = null;

    function flush(): void {
        cancel?.();
        cancel = null;
        while (events.length) send(events.splice(0, INPUT_QUEUE));
    }

    function push(event: SupportInputEvent): void {
        if (event.t === "move" && events.at(-1)?.t === "move") events[events.length - 1] = event;
        else events.push(event);
        if (events.length >= INPUT_QUEUE) return flush();
        cancel ??= nextFrame(() => {
            cancel = null;
            flush();
        });
    }

    function releaseButtons(): void {
        for (const b of buttons) push({ t: "button", b, down: false });
        buttons.clear();
    }

    return {
        move: (x, y) => push({ t: "move", x, y }),
        wheel(dx, dy) {
            if (dx || dy) push({ t: "wheel", dx, dy });
        },
        button(b, down) {
            if (down) buttons.add(b);
            else if (!buttons.delete(b)) return;
            push({ t: "button", b, down });
        },
        key(code, down, repeat = false) {
            if (down) {
                if (repeat && !repeats(code)) return;
                keys.add(code);
            } else if (!keys.delete(code)) return;
            push({ t: "key", code, down });
        },
        releaseButtons,
        release() {
            releaseButtons();
            for (const code of keys) push({ t: "key", code, down: false });
            keys.clear();
            flush();
        }
    };
}

// --- Messages larger than one frame, and the video channel ---------------------

/** The largest plaintext one encrypted frame carries: the frame less its header and the AEAD tag. */
export const SUPPORT_PLAINTEXT_BYTES = SUPPORT_FRAME_BYTES - SUPPORT_HEADER_BYTES - 16;
/** The largest whole message a receiver reassembles. */
export const SUPPORT_MESSAGE_BYTES = 8 * 1024 * 1024;

export interface SupportFragment {
    readonly flags: number;
    readonly bytes: Uint8Array;
}

/** A message as the fragments it is sent in, FIRST to LAST; a small one is a single FIRST | LAST. */
export function fragmentSupportMessage(
    message: Uint8Array,
    size: number = SUPPORT_PLAINTEXT_BYTES
): SupportFragment[] {
    if (message.length > SUPPORT_MESSAGE_BYTES) throw new SupportFrameError("Too large a message");
    const out: SupportFragment[] = [];
    let offset = 0;
    do {
        const bytes = message.subarray(offset, offset + size);
        const flags =
            (offset === 0 ? SUPPORT_FLAGS.first : 0) |
            (offset + bytes.length >= message.length ? SUPPORT_FLAGS.last : 0);
        out.push({ flags, bytes });
        offset += bytes.length;
    } while (offset < message.length);
    return out;
}

const VIDEO_VERSION = 1;
const VIDEO_HEADER_BYTES = 10;

export interface SupportVideoChunk {
    readonly keyframe: boolean;
    /** Capture time, microseconds. */
    readonly timestamp: number;
    readonly data: Uint8Array;
}

/** One encoded video chunk as a `video` message: version(1) || keyframe(1) || timestamp(8) || data. */
export function encodeSupportVideo(chunk: SupportVideoChunk): Uint8Array {
    const out = new Uint8Array(VIDEO_HEADER_BYTES + chunk.data.length);
    out[0] = VIDEO_VERSION;
    out[1] = chunk.keyframe ? 1 : 0;
    new DataView(out.buffer).setBigUint64(2, BigInt(Math.max(0, Math.trunc(chunk.timestamp))));
    out.set(chunk.data, VIDEO_HEADER_BYTES);
    return out;
}

export function decodeSupportVideo(message: Uint8Array): SupportVideoChunk {
    if (message.length < VIDEO_HEADER_BYTES || message[0] !== VIDEO_VERSION || message[1]! > 1)
        throw new SupportFrameError("Not a video message");
    const view = new DataView(message.buffer, message.byteOffset, message.byteLength);
    return {
        keyframe: message[1] === 1,
        timestamp: Number(view.getBigUint64(2)),
        data: message.subarray(VIDEO_HEADER_BYTES)
    };
}

// --- Unattended access (docs/remote-support-plan.md, P8) ---------------------

/**
 * The key a computer shows when unattended access is turned on there, and that
 * whoever connects types. It is the PAKE's password, so it never reaches the
 * instance: 12 characters of 31, about 59 bits, without the ones read alike.
 */
export const SUPPORT_ACCESS_KEY_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const SUPPORT_ACCESS_KEY_LENGTH = 12;
/** An unattended handshake has no rendezvous digits; both ends bind this instead. */
export const SUPPORT_UNATTENDED_RENDEZVOUS = "0000";

const ACCESS_KEY = new RegExp(`^[${SUPPORT_ACCESS_KEY_ALPHABET}]{${SUPPORT_ACCESS_KEY_LENGTH}}$`);

export const supportAccessKeySchema = z.string().regex(ACCESS_KEY);

/** As typed or pasted, without case, spaces or dashes; null when it is not a key. */
export function readSupportAccessKey(typed: string): string | null {
    const key = typed.replace(/[\s-]/g, "").toUpperCase();
    return ACCESS_KEY.test(key) ? key : null;
}

/** `ABCD-EFGH-JKMN` */
export function formatSupportAccessKey(key: string): string {
    return key.match(/.{1,4}/g)?.join("-") ?? "";
}

/** Uniform characters of the access alphabet, also used for pairing codes. */
export function randomSupportKey(length: number = SUPPORT_ACCESS_KEY_LENGTH): string {
    const size = SUPPORT_ACCESS_KEY_ALPHABET.length;
    const limit = 256 - (256 % size);
    let out = "";
    while (out.length < length) {
        for (const byte of crypto.getRandomValues(new Uint8Array(length))) {
            if (byte < limit && out.length < length) out += SUPPORT_ACCESS_KEY_ALPHABET[byte % size];
        }
    }
    return out;
}

/** When a computer may be reached without somebody at it. */
export interface SupportSchedule {
    /** Bit 0 is Sunday, bit 6 Saturday. */
    readonly days: number;
    /** Minutes from midnight; an end at or before the start runs into the next day. */
    readonly fromMinute: number;
    readonly toMinute: number;
    /** An IANA name, the one the person who set the hours was in. */
    readonly timeZone: string;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function isTimeZone(timeZone: string): boolean {
    try {
        new Intl.DateTimeFormat("en-US", { timeZone });
        return true;
    } catch {
        return false;
    }
}

/**
 * Milliseconds left of the allowed hours at `now`, or null outside them. A
 * window that crosses midnight belongs to the day it opened on. An unreadable
 * time zone allows nothing.
 */
export function supportScheduleLeftMs(schedule: SupportSchedule, now: Date): number | null {
    const { days, fromMinute, toMinute, timeZone } = schedule;
    if (!isTimeZone(timeZone)) return null;
    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone,
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23"
    }).formatToParts(now);
    const part = (type: string) => parts.find((each) => each.type === type)?.value ?? "";
    const day = WEEKDAYS.indexOf(part("weekday"));
    const minute = Number(part("hour")) * 60 + Number(part("minute"));
    const allowed = (which: number) => (days & (1 << ((which + 7) % 7))) !== 0;
    const span = (toMinute - fromMinute + 1440) % 1440 || 1440;
    const since = (minute - fromMinute + 1440) % 1440;
    const openedOn = minute >= fromMinute ? day : day - 1;
    if (day < 0 || since >= span || !allowed(openedOn)) return null;
    // All day, and tomorrow too: midnight does not end it.
    const more = span === 1440 && allowed(openedOn + 1) ? 1440 : 0;
    return (span - since + more) * 60_000 - (now.getTime() % 60_000);
}
