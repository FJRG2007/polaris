/**
 * The local protocol of LG's Wi-Fi soundbars and speakers - the ones the LG
 * Sound Bar and Wi-Fi Speaker apps drive, Sound Suite included - as bytes in
 * and bytes out. Pure apart from `node:crypto`; the socket is
 * `lg-speaker-link.ts`.
 *
 * LG publishes nothing about it, and LG's ThinQ developer API has no audio
 * devices at all. What follows is the protocol as the open-source
 * implementations that drive these units agree on it, and every constant here
 * is pinned by `test/home/fixtures/lg-speaker-vectors.json`, produced by that
 * implementation's own framing run through an independent AES:
 *
 * - A TCP connection to port 9741 on the unit. No account, no pairing, no
 *   handshake: whoever is on the network can connect.
 * - Each message, either way, is one frame: the byte 0x10, the length of what
 *   follows as a 32-bit big-endian number, then that many bytes of AES-256-CBC
 *   ciphertext under one fixed key and one fixed IV that every unit shares
 *   (below). The plaintext is JSON padded PKCS#7-style to a whole block.
 * - The JSON is ASCII, written with ", " and ": " between items, the way the
 *   app's own serializer writes it. Whether a unit would take compact JSON is
 *   not known, so it is never sent compact.
 * - A request is `{"cmd": "get" | "set", "data": {...}, "msg": NAME}`. The
 *   unit answers a `get` with `{"msg": NAME, "data": {...}}`, and also sends
 *   that shape unasked whenever something changes on it - its remote, its
 *   app, a TV turning it on - which is what live state is built from.
 *
 * The messages and fields relied on, each typed and validated in
 * `parseSpeakerMessage` below:
 *
 * - `SPK_LIST_VIEW_INFO`: `i_vol`, `i_vol_min`, `i_vol_max`, `b_mute`,
 *   `i_curr_func`, `b_powerstatus`, `s_user_name`. Set with `i_vol`, `b_mute`
 *   and `b_powerkey` (power).
 * - `FUNC_VIEW_INFO`: `i_curr_func` and `ai_func_list` (the inputs it has, by
 *   number). Set with `i_curr_func`.
 * - `EQ_VIEW_INFO`: `i_curr_eq` and `ai_eq_list` (its sound modes, by
 *   number). Set with `i_curr_eq`.
 * - `SETTING_VIEW_INFO`: `s_user_name`, and `i_curr_eq` on some firmware.
 * - `PRODUCT_INFO` and `MAC_INFO_DEV`: `s_uuid`, the unit's own id.
 *
 * Not verified against a real unit by anybody here, and said so on screen:
 * whether every model answers `b_powerstatus` (one that never does is shown
 * on, as other software assumes); whether `b_powerkey` wakes a unit from
 * standby on every model; the meaning of input and sound-mode numbers past
 * the ends of the tables below (shown as "Input 23", never guessed at); and
 * whether a unit accepts more than one connection at a time (only one is
 * ever held per unit).
 *
 * Server-only.
 */

import { z } from "zod";
import { createCipheriv, createDecipheriv } from "node:crypto";

/** Where every unit listens. */
export const LG_SPEAKER_PORT = 9741;

/** The key and IV every unit shares, as the apps ship them. */
export const LG_SPEAKER_KEY = Buffer.from("T^&*J%^7tr~4^%^&I(o%^!jIJ__+a0 k", "latin1");
export const LG_SPEAKER_IV = Buffer.from("'%^Ur7gy$~t+f)%@", "latin1");

/** The byte every frame starts with. */
const FRAME_MARK = 0x10;
const HEADER_BYTES = 5;
const BLOCK = 16;
/** No message a unit sends is anywhere near this: a longer one is not one. */
export const MAX_FRAME_BYTES = 64 * 1024;

// --- the vocabulary ---------------------------------------------------------------

/** What each `i_curr_func` number is, in Places' own words. Past the end is
 *  an input this table does not know, read as `input-<n>`. */
export const LG_INPUTS = [
    "wifi",
    "bluetooth",
    "portable",
    "aux",
    "optical",
    "cp",
    "hdmi",
    "arc",
    "spotify",
    "optical2",
    "hdmi2",
    "hdmi3",
    "lg-tv",
    "mic",
    "chromecast",
    "optical-arc",
    "lg-optical",
    "fm",
    "usb",
    "usb2",
    "earc"
] as const;

/** What each `i_curr_eq` number is, in Places' own words. Past the end is a
 *  mode this table does not know, read as `mode-<n>`. */
export const LG_SOUND_MODES = [
    "standard",
    "bass",
    "flat",
    "boost",
    "treble-bass",
    "user",
    "music",
    "cinema",
    "night",
    "news",
    "voice",
    "ai-sound",
    "adaptive",
    "movie",
    "bass-blast",
    "atmos",
    "dts-virtual-x",
    "bass-boost-plus",
    "dts-x",
    "ai-sound-pro",
    "clear-voice",
    "sports",
    "game"
] as const;

/** The highest number a table entry or an unknown one is read up to. */
const MAX_INDEX = 255;

function wordOf(table: readonly string[], prefix: string, index: number): string {
    return table[index] ?? `${prefix}-${index}`;
}

function indexOf(table: readonly string[], prefix: string, word: string): number | null {
    const known = table.indexOf(word);
    if (known >= 0) return known;
    const match = new RegExp(`^${prefix}-(\\d{1,3})$`).exec(word);
    const index = match ? Number(match[1]) : Number.NaN;
    return Number.isInteger(index) && index <= MAX_INDEX ? index : null;
}

export const inputWord = (index: number) => wordOf(LG_INPUTS, "input", index);
export const inputIndex = (word: string) => indexOf(LG_INPUTS, "input", word);
export const soundWord = (index: number) => wordOf(LG_SOUND_MODES, "mode", index);
export const soundIndex = (word: string) => indexOf(LG_SOUND_MODES, "mode", word);

// --- requests -----------------------------------------------------------------------

export const LG_MESSAGES = [
    "SPK_LIST_VIEW_INFO",
    "FUNC_VIEW_INFO",
    "EQ_VIEW_INFO",
    "SETTING_VIEW_INFO",
    "PRODUCT_INFO",
    "MAC_INFO_DEV"
] as const;
export type LgMessage = (typeof LG_MESSAGES)[number];

/** One request, in the key order the apps write it. */
export interface LgRequest {
    readonly cmd: "get" | "set";
    readonly data?: Readonly<Record<string, number | boolean>>;
    readonly msg: LgMessage;
}

export const getRequest = (msg: LgMessage): LgRequest => ({ cmd: "get", msg });

const setRequest = (msg: LgMessage, data: Record<string, number | boolean>): LgRequest => ({
    cmd: "set",
    data,
    msg
});

export const volumeRequest = (volume: number) =>
    setRequest("SPK_LIST_VIEW_INFO", { i_vol: Math.round(volume) });
export const muteRequest = (muted: boolean) => setRequest("SPK_LIST_VIEW_INFO", { b_mute: muted });
export const powerRequest = (on: boolean) => setRequest("SPK_LIST_VIEW_INFO", { b_powerkey: on });
export const inputRequest = (index: number) => setRequest("FUNC_VIEW_INFO", { i_curr_func: index });
export const soundRequest = (index: number) => setRequest("EQ_VIEW_INFO", { i_curr_eq: index });

/** The reads that make up a whole picture of a unit. */
export const STATE_REQUESTS: readonly LgRequest[] = [
    getRequest("SPK_LIST_VIEW_INFO"),
    getRequest("FUNC_VIEW_INFO"),
    getRequest("EQ_VIEW_INFO"),
    getRequest("PRODUCT_INFO")
];

/**
 * JSON as the apps write it: ", " and ": " between items, and everything
 * past ASCII escaped as `\uXXXX` - so the padding, counted in characters by
 * the apps, is the same count in bytes here.
 */
export function speakerJson(value: unknown): string {
    if (value === null) return "null";
    if (typeof value === "boolean") return value ? "true" : "false";
    if (typeof value === "number") {
        if (!Number.isFinite(value)) throw new Error("not a JSON number");
        return String(value);
    }
    if (typeof value === "string") {
        return JSON.stringify(value).replace(
            /[\u0080-￿]/g,
            (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`
        );
    }
    if (Array.isArray(value)) return `[${value.map(speakerJson).join(", ")}]`;
    if (typeof value === "object") {
        const entries = Object.entries(value as Record<string, unknown>).filter(
            ([, entry]) => entry !== undefined
        );
        return `{${entries.map(([key, entry]) => `${speakerJson(key)}: ${speakerJson(entry)}`).join(", ")}}`;
    }
    throw new Error("not JSON");
}

/** One request as the frame that goes on the wire. */
export function encodeFrame(request: LgRequest): Buffer {
    const plain = Buffer.from(speakerJson(request), "latin1");
    const cipher = createCipheriv("aes-256-cbc", LG_SPEAKER_KEY, LG_SPEAKER_IV);
    // PKCS#7: what the apps append, one to sixteen copies of the count.
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    const header = Buffer.alloc(HEADER_BYTES);
    header[0] = FRAME_MARK;
    header.writeUInt32BE(body.length, 1);
    return Buffer.concat([header, body]);
}

/** The JSON inside one frame's ciphertext, or null when it does not decrypt
 *  to padded text. */
export function decryptBody(body: Buffer): string | null {
    if (body.length === 0 || body.length % BLOCK !== 0) return null;
    const decipher = createDecipheriv("aes-256-cbc", LG_SPEAKER_KEY, LG_SPEAKER_IV);
    decipher.setAutoPadding(false);
    const plain = Buffer.concat([decipher.update(body), decipher.final()]);
    const pad = plain[plain.length - 1] ?? 0;
    if (pad < 1 || pad > BLOCK) return null;
    for (let index = plain.length - pad; index < plain.length; index += 1)
        if (plain[index] !== pad) return null;
    return plain.subarray(0, plain.length - pad).toString("utf8");
}

/** What came off the wire: a message, or a frame that was not one. */
export type FrameOutcome = { readonly json: unknown } | { readonly garbled: true };

/**
 * Frames out of a TCP stream, which splits and joins them as it likes. Bytes
 * before a frame mark are skipped, as the apps skip them; a length past
 * `MAX_FRAME_BYTES` is not a frame of this protocol and throws, so the
 * connection is dropped rather than read into memory.
 */
export class FrameReader {
    private buffer = Buffer.alloc(0);

    push(chunk: Buffer): FrameOutcome[] {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        const out: FrameOutcome[] = [];
        for (;;) {
            const start = this.buffer.indexOf(FRAME_MARK);
            if (start < 0) {
                this.buffer = Buffer.alloc(0);
                return out;
            }
            if (start > 0) this.buffer = this.buffer.subarray(start);
            if (this.buffer.length < HEADER_BYTES) return out;
            const length = this.buffer.readUInt32BE(1);
            if (length > MAX_FRAME_BYTES) throw new Error("frame too long");
            if (this.buffer.length < HEADER_BYTES + length) return out;
            const body = this.buffer.subarray(HEADER_BYTES, HEADER_BYTES + length);
            this.buffer = this.buffer.subarray(HEADER_BYTES + length);
            const text = decryptBody(body);
            if (text === null) {
                out.push({ garbled: true });
                continue;
            }
            try {
                out.push({ json: JSON.parse(text) });
            } catch {
                out.push({ garbled: true });
            }
        }
    }
}

// --- answers --------------------------------------------------------------------------

/** A field that reads on its own: a wrong type is the field missing, never
 *  the whole message lost. */
const index = z.number().int().min(0).max(MAX_INDEX).optional().catch(undefined);
const level = z.number().int().min(-1000).max(1000).optional().catch(undefined);
const flag = z.boolean().optional().catch(undefined);
const text = z.string().max(200).optional().catch(undefined);
const indexes = z.array(z.number().int().min(0).max(MAX_INDEX)).max(64).optional().catch(undefined);

const speakerData = z.object({
    i_vol: level,
    i_vol_min: level,
    i_vol_max: level,
    b_mute: flag,
    i_curr_func: index,
    b_powerstatus: flag,
    s_user_name: text
});
const functionData = z.object({ i_curr_func: index, ai_func_list: indexes });
const soundData = z.object({ i_curr_eq: index, ai_eq_list: indexes });
const settingData = z.object({ s_user_name: text, i_curr_eq: index });
const productData = z.object({ s_uuid: text });

const envelope = z.object({
    msg: z.string().max(64),
    data: z.record(z.unknown()).nullish()
});

/** One answer, read: what the protocol says, typed; anything else is null. */
export type SpeakerMessage =
    | { readonly msg: "SPK_LIST_VIEW_INFO"; readonly data: z.infer<typeof speakerData> }
    | { readonly msg: "FUNC_VIEW_INFO"; readonly data: z.infer<typeof functionData> }
    | { readonly msg: "EQ_VIEW_INFO"; readonly data: z.infer<typeof soundData> }
    | { readonly msg: "SETTING_VIEW_INFO"; readonly data: z.infer<typeof settingData> }
    | { readonly msg: "PRODUCT_INFO" | "MAC_INFO_DEV"; readonly data: z.infer<typeof productData> }
    | { readonly msg: "other" };

/** A decrypted message checked against the shape of its kind. Null when it
 *  is not the protocol's envelope at all. */
export function parseSpeakerMessage(json: unknown): SpeakerMessage | null {
    const outer = envelope.safeParse(json);
    if (!outer.success) return null;
    const data = outer.data.data ?? {};
    switch (outer.data.msg) {
        case "SPK_LIST_VIEW_INFO":
            return { msg: "SPK_LIST_VIEW_INFO", data: speakerData.parse(data) };
        case "FUNC_VIEW_INFO":
            return { msg: "FUNC_VIEW_INFO", data: functionData.parse(data) };
        case "EQ_VIEW_INFO":
            return { msg: "EQ_VIEW_INFO", data: soundData.parse(data) };
        case "SETTING_VIEW_INFO":
            return { msg: "SETTING_VIEW_INFO", data: settingData.parse(data) };
        case "PRODUCT_INFO":
        case "MAC_INFO_DEV":
            return { msg: outer.data.msg, data: productData.parse(data) };
        default:
            return { msg: "other" };
    }
}

// --- what a unit is, gathered ---------------------------------------------------------

/** Everything heard from one unit, merged message by message. */
export interface SpeakerState {
    readonly id: string | null;
    readonly name: string | null;
    readonly power: boolean | null;
    readonly volume: number | null;
    readonly volumeMin: number | null;
    readonly volumeMax: number | null;
    readonly muted: boolean | null;
    readonly input: number | null;
    readonly inputs: readonly number[] | null;
    readonly sound: number | null;
    readonly sounds: readonly number[] | null;
}

export const EMPTY_SPEAKER_STATE: SpeakerState = {
    id: null,
    name: null,
    power: null,
    volume: null,
    volumeMin: null,
    volumeMax: null,
    muted: null,
    input: null,
    inputs: null,
    sound: null,
    sounds: null
};

/** A state with one more message folded in. A field a message leaves out
 *  keeps what was heard before. */
export function mergeSpeakerState(state: SpeakerState, message: SpeakerMessage): SpeakerState {
    const keep = <T>(next: T | undefined, was: T): T => (next === undefined ? was : next);
    switch (message.msg) {
        case "SPK_LIST_VIEW_INFO": {
            const data = message.data;
            return {
                ...state,
                volume: keep(data.i_vol, state.volume),
                volumeMin: keep(data.i_vol_min, state.volumeMin),
                volumeMax: keep(data.i_vol_max, state.volumeMax),
                muted: keep(data.b_mute, state.muted),
                input: keep(data.i_curr_func, state.input),
                power: keep(data.b_powerstatus, state.power),
                name: keep(data.s_user_name?.trim() || undefined, state.name)
            };
        }
        case "FUNC_VIEW_INFO":
            return {
                ...state,
                input: keep(message.data.i_curr_func, state.input),
                inputs: keep(message.data.ai_func_list, state.inputs)
            };
        case "EQ_VIEW_INFO":
            return {
                ...state,
                sound: keep(message.data.i_curr_eq, state.sound),
                sounds: keep(message.data.ai_eq_list, state.sounds)
            };
        case "SETTING_VIEW_INFO":
            return {
                ...state,
                sound: keep(message.data.i_curr_eq, state.sound),
                name: keep(message.data.s_user_name?.trim() || undefined, state.name)
            };
        case "PRODUCT_INFO":
        case "MAC_INFO_DEV":
            return { ...state, id: keep(message.data.s_uuid?.trim() || undefined, state.id) };
        default:
            return state;
    }
}
