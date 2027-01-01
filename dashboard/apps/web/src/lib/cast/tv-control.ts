/**
 * Telling a television what to do, whichever make it is.
 *
 * Places' TV driver is handed one shape - read it, press a key, open an app,
 * switch it - and this speaks Roku's ECP or the Android TV remote to do it.
 * Arguments are plain data (the driver lives in an app that cannot import this),
 * and the words are Places' own: the remote keys of `tv-kinds`, an app by name.
 *
 * Server-only.
 */

import { sendWake } from "./wake";
import { ROKU_KEYS, ROKU_TV_ONLY, RokuRestricted, roku } from "./roku";
import { isIPv4 } from "node:net";
import { randomUUID } from "node:crypto";
import { discoverUnits } from "./discovery";
import { selfSignedCertificate } from "./x509";
import {
    ANDROID_APPS,
    androidScreenName,
    ANDROID_KEYS,
    FEATURE,
    POLARIS_TV_APP,
    PairingCodeError,
    PAIRING_PORT,
    openRemote,
    pairStart,
    type PairingHandle,
    type RemoteSession
} from "./android-tv";

export interface TvTarget {
    readonly protocol: "androidtv" | "roku";
    readonly address: string;
    /** The client certificate a paired Android TV knows this install by. */
    readonly cert?: string;
    readonly key?: string;
}

export interface TvRead {
    readonly name: string;
    readonly model: string;
    readonly on: boolean | null;
    readonly volume: { readonly level: number; readonly max: number } | null;
    readonly muted: boolean | null;
    readonly apps: readonly string[];
    readonly app: string | null;
    readonly playing: string | null;
    /** Play or pause, where the TV says; absent or null where it does not. */
    readonly playback?: "playing" | "paused" | "stopped" | null;
    /** The remote keys this TV acts on. */
    readonly keys: readonly string[];
    /** Whether text can be typed into it. */
    readonly text: boolean;
    /** Whether it takes a voice search spoken into the phone. */
    readonly voice: boolean;
}

export class TvRefusal extends Error {
    constructor(
        message: string,
        readonly kind: "unreachable" | "unauthorized" | "refused" = "refused"
    ) {
        super(message);
    }
}

const slug = (name: string): string =>
    name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");

/** An IPv4 address literal in a home or office range: never a name, loopback
 *  or link-local, which would point back at this server. */
const onLan = (address: string): boolean =>
    isIPv4(address) &&
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(
        address
    );

function guard(target: TvTarget): void {
    if (!onLan(target.address)) throw new TvRefusal("A TV is always on your own network.");
}

function certificate(target: TvTarget): { certPem: string; keyPem: string } {
    if (!target.cert || !target.key)
        throw new TvRefusal("This TV is not paired. Connect it again.", "unauthorized");
    return { certPem: target.cert, keyPem: target.key };
}

// --- the warm connection --------------------------------------------------------

/** How long a connection is kept after the last thing asked of it, so a remote
 *  in somebody's hand does not pay a TLS handshake per press. */
const IDLE_MS = 90_000;

interface Warm {
    readonly session: Promise<RemoteSession>;
    idle: ReturnType<typeof setTimeout> | null;
    /** Who is listening to it: while anybody is, it is never idle. */
    listeners: number;
}

/** One connection per paired TV. Bounded by the TVs of the install, and each is
 *  dropped after `IDLE_MS` of nothing.
 *
 *  Held on globalThis: Places' device watch reads the TV from instrumentation,
 *  which is bundled apart from the server actions that press its keys, and a
 *  module-scoped Map would be two Maps - two connections under one certificate,
 *  each one the TV drops in favor of the other, so a press lands only when it
 *  happens to go out on the one still open. */
const WARM = Symbol.for("polaris.cast.tv-warm");
const warm: Map<string, Warm> = ((globalThis as { [WARM]?: Map<string, Warm> })[WARM] ??=
    new Map());

function drop(id: string, entry: Warm): void {
    if (warm.get(id) === entry) warm.delete(id);
    if (entry.idle) clearTimeout(entry.idle);
    void entry.session.then((session) => session.close()).catch(() => undefined);
}

async function session(id: string, target: TvTarget, listenMs: number): Promise<RemoteSession> {
    const held = warm.get(id);
    if (held && (await held.session.catch(() => null))?.alive() === false) drop(id, held);
    // Read again: another press may have opened one while this one waited.
    let entry = warm.get(id);
    if (!entry) {
        entry = { session: openRemote(target.address, certificate(target), listenMs), idle: null, listeners: 0 };
        warm.set(id, entry);
    }
    const current = entry;
    if (current.idle) clearTimeout(current.idle);
    idleLater(id, current);
    return current.session.catch((error: unknown) => {
        drop(id, current);
        throw error;
    });
}

/** Start the wait that closes a connection nothing is using. */
function idleLater(id: string, entry: Warm): void {
    if (entry.listeners > 0) return;
    entry.idle = setTimeout(() => drop(id, entry), IDLE_MS);
    entry.idle.unref?.();
}

const warmId = (target: TvTarget): string => `${target.address}\n${target.cert ?? ""}`;

/** Run `work` on the TV's warm connection, with an unreachable TV told as one. */
async function visit<T>(
    target: TvTarget,
    listenMs: number,
    work: (link: RemoteSession) => T | Promise<T>
): Promise<T> {
    const id = warmId(target);
    try {
        return await work(await session(id, target, listenMs));
    } catch (error) {
        if (error instanceof TvRefusal) throw error;
        const message = error instanceof Error ? error.message : "";
        if (/Pair it again/.test(message)) throw new TvRefusal(message, "unauthorized");
        throw new TvRefusal("The TV did not answer.", "unreachable");
    }
}

// --- reading -------------------------------------------------------------------

async function readRoku(target: TvTarget): Promise<TvRead> {
    const [info, apps, active, playback] = await Promise.all([
        roku.info(target.address),
        roku.apps(target.address),
        roku.active(target.address),
        // A Roku in limited mode refuses this one and answers the rest.
        roku.playback(target.address).catch(() => null)
    ]).catch((error: unknown) => rokuRefusal(error));
    if (!info) throw new TvRefusal("That is not a Roku.", "refused");
    const open = apps.find((app) => app.id === active);
    return {
        name: info.name,
        model: info.model,
        on: info.power === "PowerOn",
        volume: null,
        muted: null,
        apps: apps.map((app) => app.name),
        app: open?.name ?? null,
        playing: open?.name ?? null,
        playback,
        keys: Object.keys(ROKU_KEYS).filter(
            (key) =>
                !key.startsWith("power_") &&
                (info.isTv || !ROKU_TV_ONLY.has(key)) &&
                (info.findRemote || key !== "find_remote")
        ),
        text: true,
        voice: false
    };
}

/** Package parts that say nothing about which app it is. */
const PACKAGE_NOISE = new Set([
    "com",
    "org",
    "net",
    "tv",
    "android",
    "google",
    "apps",
    "app",
    "atv",
    "androidtv",
    "leanback",
    "livingroom",
    "ninja"
]);

/**
 * What an open app is, as a word rather than its package: a system screen by
 * its name (`androidScreenName`), any other app by the part of its package that
 * names it (`com.spotify.tv.android` is `spotify`). Null when it says nothing.
 */
export function androidPlaying(pkg: string | null | undefined): string | null {
    if (!pkg) return null;
    const screen = androidScreenName(pkg);
    if (screen !== pkg) return screen;
    const parts = pkg
        .toLowerCase()
        .split(".")
        .filter((part) => part && !PACKAGE_NOISE.has(part));
    return parts[0] ?? pkg;
}

async function readAndroid(target: TvTarget): Promise<TvRead> {
    return visit(target, 1800, (link) => {
        const status = link.status();
        // Feature bits (`FEATURE`). 0 means it never said: everything is offered
        // but voice, which needs the TV's own answer to a search key.
        const features = link.features();
        const has = (bit: number): boolean => features === 0 || (features & bit) !== 0;
        const known = [...ANDROID_APPS, POLARIS_TV_APP].find((app) => app.pkg === status.app);
        return {
            name: status.model || "TV",
            model: status.model,
            on: status.on,
            volume: status.volume ? { level: status.volume.level, max: status.volume.max } : null,
            muted: status.volume ? status.volume.muted : null,
            apps: ANDROID_APPS.map((app) => app.name),
            app: known?.name ?? null,
            playing: known ? null : androidPlaying(status.app),
            keys: Object.keys(ANDROID_KEYS).filter(
                (key) =>
                    key !== "power_toggle" &&
                    (has(FEATURE.volume) || !["volume_up", "volume_down", "mute"].includes(key))
            ),
            text: has(FEATURE.text),
            voice: (features & FEATURE.voice) !== 0
        };
    });
}

export async function tvRead(target: TvTarget): Promise<TvRead> {
    guard(target);
    return target.protocol === "roku" ? readRoku(target) : readAndroid(target);
}

// --- listening -----------------------------------------------------------------

/** How often a listened-to connection is checked for silence: a TV unplugged
 *  says nothing as it goes. */
const LISTEN_CHECK_MS = 5000;

/**
 * Hear an Android TV say that its power, volume or open app changed, as its
 * remote protocol does unasked, over the same connection keys are sent on.
 * Resolves when that connection is gone or `signal` aborts; rejects when the TV
 * cannot be reached.
 */
export async function tvListen(
    target: TvTarget,
    heard: { ready(): void; changed(): void },
    signal: AbortSignal
): Promise<void> {
    guard(target);
    const id = warmId(target);
    const link = await visit(target, 1800, (open) => open);
    const entry = warm.get(id);
    if (!entry || signal.aborted) return;
    entry.listeners += 1;
    if (entry.idle) clearTimeout(entry.idle);
    let stop = () => {};
    try {
        await new Promise<void>((resolve) => {
            const gone = () => !link.alive() || warm.get(id) !== entry;
            const off = link.onChange(() => (gone() ? resolve() : heard.changed()));
            const check = setInterval(() => gone() && resolve(), LISTEN_CHECK_MS);
            check.unref?.();
            const abort = () => resolve();
            signal.addEventListener("abort", abort, { once: true });
            stop = () => {
                off();
                clearInterval(check);
                signal.removeEventListener("abort", abort);
            };
            heard.ready();
        });
    } finally {
        stop();
        entry.listeners -= 1;
        if (!link.alive()) drop(id, entry);
        else idleLater(id, entry);
    }
}

// --- doing ---------------------------------------------------------------------

function rokuRefusal(error: unknown, otherwise = "The TV did not answer."): never {
    if (error instanceof RokuRestricted) throw new TvRefusal(error.message, "refused");
    throw new TvRefusal(otherwise, "unreachable");
}

export async function tvPress(target: TvTarget, key: string): Promise<void> {
    guard(target);
    if (target.protocol === "roku") {
        if (!ROKU_KEYS[key]) throw new TvRefusal("This TV has no such key.");
        await roku.key(target.address, key).catch(rokuRefusal);
        return;
    }
    const code = ANDROID_KEYS[key];
    if (code === undefined) throw new TvRefusal("This TV has no such key.");
    await visit(target, 600, (link) => link.key(code));
}

/** Type into whatever field the TV has focused. */
export async function tvText(target: TvTarget, text: string): Promise<void> {
    guard(target);
    if (target.protocol === "roku") {
        await roku.type(target.address, text).catch(rokuRefusal);
        return;
    }
    await visit(target, 600, (link) => link.text(text));
}

/** One step of talking to the TV: `start` opens its voice search, `audio` is
 *  base64 16-bit PCM at 8 kHz mono, `end` lets it answer. */
export type TvVoiceStep =
    | { readonly step: "start" }
    | { readonly step: "audio"; readonly audio: string }
    | { readonly step: "end" };

/** The most audio one step carries: two seconds. */
export const TV_VOICE_STEP_BYTES = 32 * 1024;

export async function tvVoice(target: TvTarget, step: TvVoiceStep): Promise<void> {
    guard(target);
    if (target.protocol === "roku") throw new TvRefusal("This TV cannot be talked to.");
    if (step.step === "start") {
        await visit(target, 600, async (link) => {
            if ((link.features() & FEATURE.voice) === 0)
                throw new TvRefusal("This TV cannot be talked to.");
            await link.voiceStart().catch(() => {
                throw new TvRefusal("The TV did not start listening. Try again.");
            });
        });
        return;
    }
    if (step.step === "end") {
        await visit(target, 600, (link) => {
            const open = link.voiceSession();
            if (open !== null) link.voiceEnd(open);
        });
        return;
    }
    const samples = Buffer.from(step.audio, "base64");
    if (samples.length === 0 || samples.length > TV_VOICE_STEP_BYTES || samples.length % 2 !== 0)
        throw new TvRefusal("That audio cannot be sent to the TV.");
    await visit(target, 600, (link) => {
        const open = link.voiceSession();
        if (open === null) throw new TvRefusal("The TV stopped listening.");
        link.voiceSend(open, samples);
    });
}

export async function tvLaunch(target: TvTarget, app: string): Promise<void> {
    guard(target);
    if (target.protocol === "roku") {
        const apps = await roku.apps(target.address).catch((error: unknown) => rokuRefusal(error));
        const found = apps.find((entry) => slug(entry.name) === slug(app));
        if (!found) throw new TvRefusal("This TV does not have that app.");
        await roku
            .launch(target.address, found.id)
            .catch((error: unknown) => rokuRefusal(error, "The TV did not open that app."));
        return;
    }
    const found = [...ANDROID_APPS, POLARIS_TV_APP].find((entry) => slug(entry.name) === slug(app));
    if (!found) throw new TvRefusal("This TV does not have that app.");
    await visit(target, 600, (link) => link.appLink(found.link));
}

/** Ask a TV that stopped answering to wake, by its hardware address. */
export async function tvWake(address: string, mac: string): Promise<boolean> {
    if (address && !onLan(address)) return false;
    return sendWake(mac, address);
}

/** Switch it on or off, pressing power only when it is not already so. */
export async function tvPower(target: TvTarget, on: boolean): Promise<void> {
    guard(target);
    if (target.protocol === "roku") {
        await roku
            .key(target.address, on ? "power_on" : "power_off")
            .catch((error: unknown) => rokuRefusal(error));
        return;
    }
    // A connection held since before the TV slept can take a key and lose it:
    // power is always asked over a new one.
    const id = warmId(target);
    const held = warm.get(id);
    // One being listened to is known to be alive, and dropping it would deafen
    // Polaris to the TV.
    if (held && held.listeners === 0) drop(id, held);
    await visit(target, 2500, (link) => {
        const now = link.status().on;
        // Power is one key that flips: pressed blind it could do the opposite.
        if (now === null)
            throw new TvRefusal("The TV did not say whether it is on.", "unreachable");
        if (now === on) return;
        link.key(ANDROID_KEYS.power_toggle!);
    });
}

// --- pairing (Android TV) -------------------------------------------------------

interface Waiting {
    readonly handle: PairingHandle;
    readonly cert: { certPem: string; keyPem: string };
    readonly address: string;
    readonly expires: number;
}

/** On globalThis for the same reason as `warm`: one attempt, whoever asks. */
const WAITING = Symbol.for("polaris.cast.tv-pairing");
const waiting: Map<string, Waiting> = ((globalThis as { [WAITING]?: Map<string, Waiting> })[
    WAITING
] ??= new Map());
const PAIRING_MS = 5 * 60 * 1000;

function forgetOld(): void {
    const now = Date.now();
    for (const [id, entry] of waiting) {
        if (entry.expires < now) {
            entry.handle.close();
            waiting.delete(id);
        }
    }
}

/** Puts a six-digit code on the TV's screen. The id is what finishes it. */
export async function tvPairBegin(address: string): Promise<string> {
    if (!onLan(address)) throw new TvRefusal("A TV is always on your own network.");
    forgetOld();
    const cert = selfSignedCertificate("Polaris");
    try {
        const handle = await pairStart(address, cert);
        const id = randomUUID();
        waiting.set(id, { handle, cert, address, expires: Date.now() + PAIRING_MS });
        return id;
    } catch {
        throw new TvRefusal(
            `The TV did not start pairing. Check that it is on and on the same network (port ${PAIRING_PORT}).`,
            "unreachable"
        );
    }
}

/** The certificate the TV now knows, once the code on its screen is accepted. A
 *  code that does not match keeps the attempt open for another try. */
export async function tvPairEnd(id: string, code: string): Promise<{ cert: string; key: string }> {
    forgetOld();
    const entry = waiting.get(id);
    if (!entry) throw new TvRefusal("Pairing ran out of time. Start again.", "refused");
    try {
        await entry.handle.finish(code);
    } catch (error) {
        if (error instanceof PairingCodeError) throw new TvRefusal(error.message, "refused");
        waiting.delete(id);
        entry.handle.close();
        throw new TvRefusal("The TV did not accept that code. Start again.", "refused");
    }
    waiting.delete(id);
    return { cert: entry.cert.certPem, key: entry.cert.keyPem };
}

// --- finding --------------------------------------------------------------------

export interface TvFound {
    readonly protocol: "androidtv" | "roku";
    readonly address: string;
    readonly name: string;
    readonly model: string;
    readonly network: string | null;
}

/** The TVs the scan found that can be remote-controlled: Roku and Android TV. */
export async function tvFound(): Promise<TvFound[]> {
    return (await discoverUnits()).flatMap((unit): TvFound[] => {
        const protocol = unit.protocols.includes("roku")
            ? "roku"
            : unit.protocols.includes("androidtv")
              ? "androidtv"
              : null;
        return protocol
            ? [
                  {
                      protocol,
                      address: unit.address,
                      name: unit.name,
                      model: unit.model,
                      network: unit.network?.name ?? unit.network?.cidr ?? null
                  }
              ]
            : [];
    });
}
