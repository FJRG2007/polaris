/**
 * The Android TV / Google TV remote protocol (v2), which TCL's Google TV models,
 * Sony, Philips, Xiaomi and the rest of that family answer.
 *
 * Two TLS ports. Pairing (6467) shows a six-digit code on the TV; the client
 * proves it saw it by sending a SHA-256 over both certificates' RSA keys and the
 * code, and the TV then remembers the client's certificate. Remote (6466) takes
 * that certificate and speaks protobuf messages: it sends the TV's power, volume
 * and current app, and takes key presses and app links.
 *
 * Message layouts follow the open implementations (androidtvremote2, Home
 * Assistant's `androidtv_remote`). The builders and parsers are pure; the sockets
 * are `pairStart` and `openRemote` at the bottom.
 */

import { connect, type TLSSocket } from "node:tls";
import { createHash, X509Certificate } from "node:crypto";
import {
    decode,
    delimited,
    enc,
    firstBytes,
    firstString,
    firstUint,
    splitDelimited
} from "./protobuf";

export const PAIRING_PORT = 6467;
export const REMOTE_PORT = 6466;

// --- pairing messages ----------------------------------------------------------

const STATUS_OK = 200;
const PROTOCOL = 2;

function outer(field: number, body: readonly number[]): Buffer {
    return delimited([
        ...enc.uint(1, PROTOCOL),
        ...enc.uint(2, STATUS_OK),
        ...enc.message(field, body)
    ]);
}

const ENCODING = [...enc.uint(1, 3), ...enc.uint(2, 6)];

export const pairing = {
    request: (client: string): Buffer =>
        outer(10, [...enc.string(1, "atvremote"), ...enc.string(2, client)]),
    options: (): Buffer => outer(20, [...enc.message(1, ENCODING), ...enc.uint(3, 1)]),
    configuration: (): Buffer => outer(30, [...enc.message(1, ENCODING), ...enc.uint(2, 1)]),
    secret: (hash: Buffer): Buffer => outer(40, enc.bytes(1, hash))
};

export type PairingReply =
    "request-ack" | "options" | "configuration-ack" | "secret-ack" | "refused" | "other";

export function readPairingReply(message: Uint8Array): PairingReply {
    const fields = decode(message);
    if (firstUint(fields, 2) !== STATUS_OK) return "refused";
    if (firstBytes(fields, 11)) return "request-ack";
    if (firstBytes(fields, 20)) return "options";
    if (firstBytes(fields, 31) !== null) return "configuration-ack";
    if (firstBytes(fields, 41)) return "secret-ack";
    return "other";
}

export interface RsaKey {
    readonly modulus: Buffer;
    readonly exponent: Buffer;
}

/** The RSA public key of a certificate, as the minimal big-endian bytes the hash wants. */
export function rsaKeyOf(certificate: Buffer | string): RsaKey {
    const jwk = new X509Certificate(certificate).publicKey.export({ format: "jwk" });
    if (!jwk.n || !jwk.e) throw new Error("The certificate has no RSA key");
    const trim = (bytes: Buffer): Buffer => {
        let at = 0;
        while (at < bytes.length - 1 && bytes[at] === 0) at++;
        return bytes.subarray(at);
    };
    return {
        modulus: trim(Buffer.from(jwk.n, "base64url")),
        exponent: trim(Buffer.from(jwk.e, "base64url"))
    };
}

/**
 * The proof the code was read off the TV, or null when the code does not match
 * its own check byte (a mistyped code, caught before anything is sent).
 */
export function pairingSecret(client: RsaKey, server: RsaKey, code: string): Buffer | null {
    if (!/^[0-9a-fA-F]{6}$/.test(code)) return null;
    const hash = createHash("sha256")
        .update(client.modulus)
        .update(client.exponent)
        .update(server.modulus)
        .update(server.exponent)
        .update(Buffer.from(code.slice(2), "hex"))
        .digest();
    return hash[0] === Number.parseInt(code.slice(0, 2), 16) ? hash : null;
}

// --- remote messages -----------------------------------------------------------

/** The features this client asks for: ping, keys, text input, voice, power,
 *  volume, app links. Voice (8) makes the TV answer a search key with a voice
 *  session the phone's microphone can talk into. */
const WANTED_FEATURES = 1 | 2 | 4 | 8 | 32 | 64 | 512;

/** Feature bits a TV reports, for what the remote offers. */
export const FEATURE = { text: 4, voice: 8, volume: 64 } as const;

/** Audio a voice session takes: 16-bit PCM, 8 kHz, mono. The TV closes the
 *  connection on a payload over 20 KiB, and some (Shield) drop one under 8 KiB. */
export const VOICE_CHUNK_MAX = 20 * 1024;
export const VOICE_CHUNK_MIN = 8 * 1024;

export const remoteMessage = {
    configure: (supported: number): Buffer =>
        delimited(
            enc.message(1, [
                ...enc.uint(1, supported & WANTED_FEATURES),
                ...enc.message(2, [
                    ...enc.string(1, "Polaris"),
                    ...enc.string(2, "Polaris"),
                    ...enc.uint(3, 1),
                    ...enc.string(4, "1"),
                    ...enc.string(5, "atvremote"),
                    ...enc.string(6, "1.0.0")
                ])
            ])
        ),
    active: (supported: number): Buffer =>
        delimited(enc.message(2, enc.uint(1, supported & WANTED_FEATURES))),
    ping: (value: number): Buffer => delimited(enc.message(9, enc.uint(1, value))),
    key: (code: number): Buffer =>
        delimited(enc.message(10, [...enc.uint(1, code), ...enc.uint(2, 3)])),
    appLink: (link: string): Buffer => delimited(enc.message(90, enc.string(1, link))),
    /** Accepts the voice session the TV opened after a search key. */
    voiceBegin: (session: number): Buffer => delimited(enc.message(30, enc.uint(1, session))),
    voicePayload: (session: number, samples: Uint8Array): Buffer =>
        delimited(enc.message(31, [...enc.uint(1, session), ...enc.bytes(2, samples)])),
    voiceEnd: (session: number): Buffer => delimited(enc.message(32, enc.uint(1, session))),
    /** Types `text` at the cursor of the focused field (`remote_ime_batch_edit`).
     *  The counters are the field's, as the TV last reported them. */
    text: (text: string, imeCounter: number, fieldCounter: number): Buffer => {
        const value = [
            ...enc.uint(1, text.length),
            ...enc.uint(2, text.length),
            ...enc.string(3, text)
        ];
        const edit = [...enc.uint(1, 1), ...enc.message(2, value)];
        return delimited(
            enc.message(21, [
                ...enc.uint(1, imeCounter),
                ...enc.uint(2, fieldCounter),
                ...enc.message(3, edit)
            ])
        );
    }
};

export type RemoteEvent =
    | {
          readonly type: "configure";
          readonly features: number;
          readonly model: string;
          readonly vendor: string;
      }
    | { readonly type: "active" }
    | { readonly type: "ping"; readonly value: number }
    | { readonly type: "start"; readonly on: boolean }
    | {
          readonly type: "volume";
          readonly level: number;
          readonly max: number;
          readonly muted: boolean;
      }
    | {
          readonly type: "app";
          readonly app: string;
          readonly imeCounter: number;
          readonly fieldCounter: number;
      }
    | {
          readonly type: "ime";
          readonly imeCounter: number | null;
          readonly fieldCounter: number | null;
      }
    | { readonly type: "voice"; readonly session: number }
    | { readonly type: "error" }
    | { readonly type: "other" };

export function readRemoteEvent(message: Uint8Array): RemoteEvent {
    const fields = decode(message);
    const configure = firstBytes(fields, 1);
    if (configure) {
        const inner = decode(configure);
        const info = decode(firstBytes(inner, 2) ?? new Uint8Array());
        return {
            type: "configure",
            features: firstUint(inner, 1) ?? 0,
            model: firstString(info, 1) ?? "",
            vendor: firstString(info, 2) ?? ""
        };
    }
    if (firstBytes(fields, 2)) return { type: "active" };
    if (firstBytes(fields, 3)) return { type: "error" };
    const ping = firstBytes(fields, 8);
    if (ping) return { type: "ping", value: firstUint(decode(ping), 1) ?? 0 };
    const start = firstBytes(fields, 40);
    if (start) return { type: "start", on: firstUint(decode(start), 1) === 1 };
    const volume = firstBytes(fields, 50);
    if (volume) {
        const inner = decode(volume);
        return {
            type: "volume",
            level: firstUint(inner, 7) ?? 0,
            max: firstUint(inner, 6) ?? 100,
            muted: firstUint(inner, 8) === 1
        };
    }
    const inject = firstBytes(fields, 20);
    if (inject) {
        const inner = decode(inject);
        const info = decode(firstBytes(inner, 1) ?? new Uint8Array());
        const app = firstString(info, 12);
        const status = decode(firstBytes(inner, 2) ?? new Uint8Array());
        if (app)
            return {
                type: "app",
                app,
                imeCounter: firstUint(info, 1) ?? 0,
                fieldCounter: firstUint(status, 1) ?? 0
            };
    }
    const show = firstBytes(fields, 22);
    if (show) {
        const status = decode(firstBytes(decode(show), 2) ?? new Uint8Array());
        return { type: "ime", imeCounter: null, fieldCounter: firstUint(status, 1) };
    }
    const voice = firstBytes(fields, 30);
    if (voice) return { type: "voice", session: firstUint(decode(voice), 1) ?? 0 };
    const batch = firstBytes(fields, 21);
    if (batch) {
        const inner = decode(batch);
        return { type: "ime", imeCounter: firstUint(inner, 1), fieldCounter: firstUint(inner, 2) };
    }
    return { type: "other" };
}

// --- vocabulary ------------------------------------------------------------------

/** Android's key codes for Polaris' remote keys. */
export const ANDROID_KEYS: Readonly<Record<string, number>> = {
    home: 3,
    back: 4,
    up: 19,
    down: 20,
    left: 21,
    right: 22,
    ok: 23,
    volume_up: 24,
    volume_down: 25,
    power_toggle: 26,
    menu: 82,
    play_pause: 85,
    stop: 86,
    forward: 90,
    rewind: 89,
    next: 87,
    previous: 88,
    mute: 164,
    channel_up: 166,
    channel_down: 167,
    input_tv: 170,
    input_pick: 178,
    input_hdmi1: 243,
    input_hdmi2: 244,
    input_hdmi3: 245,
    input_hdmi4: 246,
    num_0: 7,
    num_1: 8,
    num_2: 9,
    num_3: 10,
    num_4: 11,
    num_5: 12,
    num_6: 13,
    num_7: 14,
    num_8: 15,
    num_9: 16,
    enter: 66,
    backspace: 67,
    search: 84,
    assistant: 219,
    info: 165,
    guide: 172,
    captions: 175,
    settings: 176,
    last_channel: 229,
    red: 183,
    green: 184,
    yellow: 185,
    blue: 186
};

/** Apps launched by link, which a Google TV opens when the app is installed. */
/**
 * Polaris TV, opened by package: `market://launch?id=` is what the stock
 * launcher answers for the Android TV Remote's "launch app", and Polaris TV's
 * own AppLaunchActivity answers it too when it is the home screen. Kept out of
 * `ANDROID_APPS`, which every Android TV is offered whether it has the app or
 * not: Polaris shows this one only where an account's Polaris TV is on the TV.
 */
export const POLARIS_TV_APP = {
    name: "Polaris TV",
    link: "market://launch?id=app.polaris.tv",
    pkg: "app.polaris.tv"
} as const;

export const ANDROID_APPS: ReadonlyArray<{
    readonly name: string;
    readonly link: string;
    readonly pkg: string;
}> = [
    { name: "YouTube", link: "https://www.youtube.com", pkg: "com.google.android.youtube.tv" },
    { name: "Netflix", link: "https://www.netflix.com/title", pkg: "com.netflix.ninja" },
    {
        name: "Prime Video",
        link: "https://app.primevideo.com",
        pkg: "com.amazon.amazonvideo.livingroom"
    },
    { name: "Disney Plus", link: "https://www.disneyplus.com", pkg: "com.disney.disneyplus" },
    { name: "Spotify", link: "spotify://", pkg: "com.spotify.tv.android" },
    { name: "Plex", link: "plex://", pkg: "com.plexapp.android" },
    {
        name: "Settings",
        link: "android-app://com.android.tv.settings",
        pkg: "com.android.tv.settings"
    }
];

/**
 * The system's own screens, by package, under the names a person knows them by:
 * a TV on its screensaver reports the screensaver's package as the app in front,
 * and that package means nothing to whoever reads it.
 */
const ANDROID_SYSTEM_SCREENS: Readonly<Record<string, string>> = {
    "com.google.android.apps.tv.dreamx": "Screensaver",
    "com.google.android.backdrop": "Screensaver",
    "com.android.dreams.basic": "Screensaver",
    "com.google.android.apps.tv.launcherx": "Home screen",
    "com.google.android.tvlauncher": "Home screen"
};

/** The name of what a TV has in front, or its package when nothing names it. */
export function androidScreenName(pkg: string): string {
    return Object.hasOwn(ANDROID_SYSTEM_SCREENS, pkg) ? ANDROID_SYSTEM_SCREENS[pkg]! : pkg;
}

// --- sockets ---------------------------------------------------------------------

/** How long a TV gets to accept the connection. Pairing waits on a person
 *  anyway; the remote is asked for at a press, and a TV on the same network
 *  that is awake answers in milliseconds, so one that is silent for longer is
 *  asleep and better woken than waited for. */
const PAIRING_CONNECT_MS = 10_000;
const REMOTE_CONNECT_MS = 4_000;

function open(
    address: string,
    port: number,
    cert: { certPem: string; keyPem: string },
    connectMs = PAIRING_CONNECT_MS
): Promise<TLSSocket> {
    return new Promise((resolve, reject) => {
        // The TV's certificate is its own and unsigned by anything we trust; the
        // pairing code is what proves it is the TV on the screen.
        const socket = connect(
            {
                host: address,
                port,
                cert: cert.certPem,
                key: cert.keyPem,
                rejectUnauthorized: false
            },
            () => {
                // The deadline is for connecting. Pairing then waits minutes for a
                // person to type the code; each reply has its own.
                socket.setTimeout(0);
                resolve(socket);
            }
        );
        socket.setTimeout(connectMs, () => socket.destroy(new Error("The TV did not answer")));
        socket.once("error", reject);
    });
}

/** Reads delimited messages from a socket as they arrive. */
function messages(socket: TLSSocket, onMessage: (message: Uint8Array) => void): void {
    let held: Uint8Array = new Uint8Array();
    socket.on("data", (chunk) => {
        const joined = new Uint8Array(held.length + chunk.length);
        joined.set(held);
        joined.set(chunk, held.length);
        const { messages: whole, rest } = splitDelimited(joined);
        held = rest;
        for (const message of whole) onMessage(message);
    });
}

export interface PairingHandle {
    /** Sends the code's proof; resolves once the TV accepts it. */
    finish(code: string): Promise<void>;
    close(): void;
}

/** Start pairing: connects, runs the handshake and leaves the code on the TV's screen. */
export async function pairStart(
    address: string,
    cert: { certPem: string; keyPem: string },
    client = "Polaris"
): Promise<PairingHandle> {
    const socket = await open(address, PAIRING_PORT, cert);
    const serverRaw = socket.getPeerCertificate(true).raw;
    const waiting: Array<(reply: PairingReply) => void> = [];
    messages(socket, (message) => waiting.shift()?.(readPairingReply(message)));
    const expect = (): Promise<PairingReply> =>
        new Promise((resolve, reject) => {
            waiting.push(resolve);
            socket.once("close", () => reject(new Error("The TV closed the connection")));
            setTimeout(() => reject(new Error("The TV did not answer")), 10_000).unref();
        });
    const step = async (send: Buffer, want: PairingReply): Promise<void> => {
        const reply = expect();
        socket.write(send);
        if ((await reply) !== want) throw new Error("The TV refused pairing");
    };
    try {
        await step(pairing.request(client), "request-ack");
        await step(pairing.options(), "options");
        await step(pairing.configuration(), "configuration-ack");
    } catch (error) {
        socket.destroy();
        throw error;
    }
    return {
        async finish(code) {
            const secret = pairingSecret(rsaKeyOf(cert.certPem), rsaKeyOf(serverRaw), code.trim());
            if (!secret) throw new PairingCodeError();
            await step(pairing.secret(secret), "secret-ack");
            socket.end();
        },
        close: () => socket.destroy()
    };
}

/** The code did not match: mistyped, or from an earlier attempt. */
export class PairingCodeError extends Error {
    constructor() {
        super("That code does not match the one on the TV.");
    }
}

export interface RemoteStatus {
    readonly on: boolean | null;
    readonly volume: {
        readonly level: number;
        readonly max: number;
        readonly muted: boolean;
    } | null;
    readonly app: string | null;
    readonly model: string;
    readonly vendor: string;
}

export interface RemoteLink {
    key(code: number): void;
    appLink(link: string): void;
    text(text: string): void;
    status(): RemoteStatus;
    /** The feature bits the TV said it supports, 0 before it said. */
    features(): number;
    /** Opens a voice session: a search key, then the TV's answer accepted.
     *  Rejects when the TV opened none. One at a time; a new one ends the last. */
    voiceStart(): Promise<number>;
    /** PCM for the open session, cut and padded to what the TV takes. */
    voiceSend(session: number, samples: Uint8Array): void;
    voiceEnd(session: number): void;
    /** The open voice session, or null. */
    voiceSession(): number | null;
}

/** How long a TV gets to answer a search key with a voice session. */
const VOICE_BEGIN_MS = 2_500;
/** An int32 session id read as a varint: a negative one (-1, "none") comes
 *  back as a number past this. */
const SESSION_MAX = 2 ** 31 - 1;

/** `samples` as payloads the TV takes: at most `VOICE_CHUNK_MAX`, the last
 *  padded with silence to `VOICE_CHUNK_MIN`. */
export function voicePieces(samples: Uint8Array): Uint8Array[] {
    const pieces: Uint8Array[] = [];
    for (let at = 0; at < samples.length; at += VOICE_CHUNK_MAX) {
        const piece = samples.subarray(at, at + VOICE_CHUNK_MAX);
        if (piece.length >= VOICE_CHUNK_MIN) pieces.push(piece);
        else {
            const padded = new Uint8Array(VOICE_CHUNK_MIN);
            padded.set(piece);
            pieces.push(padded);
        }
    }
    return pieces;
}

/** A remote connection kept open, for as long as somebody is using it. */
export interface RemoteSession extends RemoteLink {
    /** False once the TV closed it, refused it or stopped pinging. */
    alive(): boolean;
    /** Told whenever the TV says its power, volume or open app, and when the
     *  connection closes. Returns how to stop being told. */
    onChange(listener: () => void): () => void;
    close(): void;
}

/** The TV pings every few seconds; longer than this without a byte is a dead
 *  line (a TV unplugged sends no close). */
const SILENCE_MS = 20_000;

/**
 * Connect to a paired TV, shake hands and let it say how it is (power, volume,
 * app). Resolves as soon as it has said whether it is on, or after `listenMs`.
 * A TV that is unreachable or does not know this certificate rejects.
 */
export async function openRemote(
    address: string,
    cert: { certPem: string; keyPem: string },
    listenMs: number
): Promise<RemoteSession> {
    const socket = await open(address, REMOTE_PORT, cert, REMOTE_CONNECT_MS);
    let on: boolean | null = null;
    let volume: RemoteStatus["volume"] = null;
    let app: string | null = null;
    let model = "";
    let vendor = "";
    let features = 0;
    let imeCounter = 0;
    let fieldCounter = 0;
    let refused = false;
    let dropped = false;
    let voice: number | null = null;
    let voiceWaiter: ((session: number | null) => void) | null = null;
    let heard = Date.now();
    const listeners = new Set<() => void>();
    const tell = () => {
        for (const listener of listeners) listener();
    };
    let ready: () => void = () => undefined;
    const settled = new Promise<void>((resolve) => (ready = resolve));
    socket.on("error", () => (dropped = true));
    socket.on("close", () => {
        dropped = true;
        ready();
        tell();
    });
    socket.on("data", () => (heard = Date.now()));
    messages(socket, (message) => {
        const event = readRemoteEvent(message);
        switch (event.type) {
            case "configure":
                model = event.model;
                vendor = event.vendor;
                features = event.features;
                socket.write(remoteMessage.configure(event.features));
                socket.write(remoteMessage.active(event.features));
                break;
            case "ping":
                socket.write(remoteMessage.ping(event.value));
                break;
            case "start":
                on = event.on;
                // The volume follows the power straight after; a moment for it.
                setTimeout(ready, 150).unref();
                tell();
                break;
            case "volume":
                volume = { level: event.level, max: event.max, muted: event.muted };
                tell();
                break;
            case "app":
                app = event.app;
                imeCounter = event.imeCounter || imeCounter;
                fieldCounter = event.fieldCounter || fieldCounter;
                tell();
                break;
            case "ime":
                imeCounter = event.imeCounter || imeCounter;
                fieldCounter = event.fieldCounter || fieldCounter;
                break;
            case "voice":
                if (voiceWaiter) voiceWaiter(event.session <= SESSION_MAX ? event.session : null);
                break;
            case "error":
                refused = true;
                ready();
                break;
        }
    });
    socket.on("close", () => voiceWaiter?.(null));
    const limit = setTimeout(ready, listenMs);
    await settled;
    clearTimeout(limit);
    if (refused || dropped) {
        socket.destroy();
        throw new Error(
            refused
                ? "The TV does not accept this connection any more. Pair it again."
                : "The TV closed the connection"
        );
    }
    const alive = (): boolean =>
        !dropped && !refused && !socket.destroyed && Date.now() - heard < SILENCE_MS;
    const write = (message: Buffer): void => {
        if (!alive()) throw new Error("The TV closed the connection");
        socket.write(message);
    };
    return {
        key: (code) => write(remoteMessage.key(code)),
        appLink: (link) => write(remoteMessage.appLink(link)),
        text: (text) => write(remoteMessage.text(text, imeCounter, fieldCounter)),
        status: () => ({ on, volume, app, model, vendor }),
        features: () => features,
        alive,
        onChange: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        voiceStart: async () => {
            if (voice !== null) {
                write(remoteMessage.voiceEnd(voice));
                voice = null;
            }
            voiceWaiter?.(null);
            const answered = new Promise<number | null>((resolve) => {
                const timer = setTimeout(() => resolve(null), VOICE_BEGIN_MS);
                timer.unref?.();
                voiceWaiter = (session) => {
                    clearTimeout(timer);
                    voiceWaiter = null;
                    resolve(session);
                };
            });
            write(remoteMessage.key(ANDROID_KEYS.search!));
            const session = await answered;
            if (session === null) throw new Error("The TV did not start listening");
            write(remoteMessage.voiceBegin(session));
            voice = session;
            return session;
        },
        voiceSend: (session, samples) => {
            if (voice !== session) throw new Error("That voice session is over");
            for (const piece of voicePieces(samples)) write(remoteMessage.voicePayload(session, piece));
        },
        voiceEnd: (session) => {
            if (voice !== session) return;
            voice = null;
            write(remoteMessage.voiceEnd(session));
        },
        voiceSession: () => voice,
        alive,
        close: () => socket.destroy()
    };
}
