/**
 * A phone used as a game's controller. The game's page opens a pad and shows
 * its code (and a QR of the link that carries it); a phone signed in to Polaris
 * claims it by that code, or with one tap when it is signed in to the same
 * account, and from then on its sticks and buttons reach the game and the
 * game's rumbles reach the phone.
 *
 * Nothing is stored: a pad lives in this process for as long as the game that
 * opened it is listening, the same in-process pattern as the Tasks live bus
 * (`lib/tasks/live.ts`). The registry is held on a `Symbol.for` key so a dev
 * module re-evaluation does not strand the open pads on an old Map.
 */

import { z } from "zod";
import { randomBytes, randomInt } from "node:crypto";

/** How long a pad's code can be typed once it is shown, and how long a pad no
 *  game is listening to waits before it is dropped. */
export const PAD_UNCLAIMED_MS = 10 * 60_000;
/** How long a pad outlives its game's stream, so a reconnecting page finds it again. */
export const PAD_RECONNECT_MS = 15_000;
/** How long a phone's hold outlives its stream: a locked screen or a lost signal
 *  must not keep the pad from whoever picks it up next. */
export const PHONE_GONE_MS = 30_000;
/** Open pads one account may hold at once, and in the whole instance. */
const PER_OWNER = 4;
const TOTAL = 2_000;
const CODE_DIGITS = 6;

/** One snapshot of the phone's controls, in the W3C standard gamepad layout. */
export const padFrameSchema = z.object({
    axes: z.array(z.number().finite().min(-1).max(1)).length(4),
    buttons: z.array(z.number().finite().min(0).max(1)).length(17)
});
export type PadFrame = z.infer<typeof padFrameSchema>;

export const rumbleSchema = z.object({
    strong: z.number().finite().min(0).max(1),
    weak: z.number().finite().min(0).max(1),
    duration: z.number().int().min(1).max(2_000)
});
export type Rumble = z.infer<typeof rumbleSchema>;

/** A WebRTC offer or answer, for the phone to reach the game's page directly. */
export const sdpSchema = z.string().min(1).max(16_000);

export type HostEvent =
    | { kind: "input"; frame: PadFrame }
    | { kind: "phone"; connected: boolean; name: string }
    | { kind: "offer"; sdp: string };
export type PhoneEvent =
    | { kind: "rumble"; rumble: Rumble }
    | { kind: "answer"; sdp: string }
    /** Whether the game's page is listening: a phone says so rather than pressing into nothing. */
    | { kind: "game"; listening: boolean }
    /** The same account took the pad on another page or phone. */
    | { kind: "taken" }
    | { kind: "closed" };

interface Pad {
    readonly id: string;
    /** Spent by the phone that types it: a new one is made at once. */
    code: string;
    readonly ownerId: string;
    readonly openedAt: number;
    /** The game it was opened for (its id) and the device it is open on, as
     *  the owner's phone lists it; empty when not known. */
    readonly game: string;
    readonly device: string;
    /** Until when its code may be typed; 0 while the game has not shown it. A
     *  pad opened with the game, before anyone asked to pair, is the owner's to
     *  tap only, so an open game tab is no code for a stranger to guess. */
    codeUntil: number;
    phone: { token: string; userId: string; name: string } | null;
    readonly hosts: Set<(event: HostEvent) => void>;
    /** Ends each game stream, so a closed pad is not a stream left open and deaf. */
    readonly hostEnds: Set<() => void>;
    readonly phones: Set<(event: PhoneEvent) => void>;
    unheard: ReturnType<typeof setTimeout> | null;
    /** Set while the phone holds the pad with no stream open. */
    gone: ReturnType<typeof setTimeout> | null;
    /** Takes the game off the screen it is on (a TV); null where there is nothing to take off. */
    readonly stop: (() => void) | null;
}

const KEY = Symbol.for("polaris.arcade.phone-pads");
const store = globalThis as unknown as Record<symbol, Map<string, Pad> | undefined>;
const pads: Map<string, Pad> = (store[KEY] ??= new Map());

function emit<T>(listeners: Set<(event: T) => void>, event: T) {
    for (const listener of listeners) {
        try {
            listener(event);
        } catch {
            // One dead stream never stops the rest
        }
    }
}

/** Drops pads nobody claimed in time and nobody is listening to. */
function sweep(now = Date.now()) {
    for (const pad of pads.values()) {
        // A game still listening keeps its pad for as long as it stays open
        if (pad.hosts.size === 0 && now - pad.openedAt > PAD_UNCLAIMED_MS) closePad(pad.id);
    }
}

function freshCode(): string {
    const live = new Set([...pads.values()].map((pad) => pad.code));
    for (;;) {
        const code = String(randomInt(0, 10 ** CODE_DIGITS)).padStart(CODE_DIGITS, "0");
        if (!live.has(code)) return code;
    }
}

/**
 * Opens a pad for `ownerId`, or null where they (or the instance) hold too many.
 * `byCode: false` opens it for the owner's one tap only, until `offerCode`.
 */
export function openPad(
    ownerId: string,
    about: { game?: string; device?: string; byCode?: boolean; stop?: () => void } = {}
): { id: string; code: string } | null {
    sweep();
    // A page reloaded within the reconnect window gets its own pad back, phone and all
    const lost = about.game
        ? [...pads.values()].find(
              (pad) =>
                  pad.unheard !== null &&
                  pad.ownerId === ownerId &&
                  pad.game === about.game &&
                  pad.device === (about.device ?? "")
          )
        : undefined;
    if (lost) return reusePad(lost.id, ownerId, about.byCode !== false);
    const owned = [...pads.values()].filter((pad) => pad.ownerId === ownerId);
    // The oldest of the owner's pads makes way: a reloaded game tab leaves one behind
    const oldest = owned[0];
    if (owned.length >= PER_OWNER && oldest) closePad(oldest.id);
    if (pads.size >= TOTAL) return null;
    const pad: Pad = {
        id: randomBytes(16).toString("hex"),
        code: freshCode(),
        ownerId,
        openedAt: Date.now(),
        game: about.game ?? "",
        device: about.device ?? "",
        codeUntil: about.byCode === false ? 0 : Date.now() + PAD_UNCLAIMED_MS,
        phone: null,
        hosts: new Set(),
        hostEnds: new Set(),
        phones: new Set(),
        unheard: null,
        gone: null,
        stop: about.stop ?? null
    };
    pads.set(pad.id, pad);
    return { id: pad.id, code: pad.code };
}

/**
 * A pad its owner still has open, for a game asking again: the same session
 * rather than a second one. Null when it is gone or somebody else's.
 */
export function reusePad(
    id: string,
    ownerId: string,
    byCode: boolean
): { id: string; code: string } | null {
    const pad = pads.get(id);
    if (!pad || pad.ownerId !== ownerId) return null;
    return byCode ? offerCode(id, ownerId) : { id: pad.id, code: pad.code };
}

/** Closes a pad and tells its phone so. */
export function closePad(id: string) {
    const pad = pads.get(id);
    if (!pad) return;
    pads.delete(id);
    if (pad.unheard) clearTimeout(pad.unheard);
    if (pad.gone) clearTimeout(pad.gone);
    emit(pad.phones, { kind: "closed" });
    pad.hosts.clear();
    pad.phones.clear();
    const ends = [...pad.hostEnds];
    pad.hostEnds.clear();
    for (const end of ends) {
        try {
            end();
        } catch {
            // One dead stream never stops the rest
        }
    }
}

/** Lets the pad's code be typed from now, for the owner's game to show; null when it is not theirs. */
export function offerCode(id: string, ownerId: string): { id: string; code: string } | null {
    const pad = pads.get(id);
    if (!pad || pad.ownerId !== ownerId) return null;
    const now = Date.now();
    // A code past half its life makes way for a new one, so none is typed for long
    if (pad.codeUntil !== 0 && pad.codeUntil - now < PAD_UNCLAIMED_MS / 2) pad.code = freshCode();
    pad.codeUntil = now + PAD_UNCLAIMED_MS;
    return { id: pad.id, code: pad.code };
}

/** Closes a pad for the account that opened it; false when it is not theirs. */
export function closeOwnedPad(id: string, ownerId: string): boolean {
    if (pads.get(id)?.ownerId !== ownerId) return false;
    closePad(id);
    return true;
}

/** The owner's pads still waiting for a phone, newest first: what the phone offers with one tap. */
export function waitingPads(
    ownerId: string
): { id: string; openedAt: number; game: string; device: string }[] {
    sweep();
    return [...pads.values()]
        .filter((pad) => pad.ownerId === ownerId && !pad.phone)
        .sort((a, b) => b.openedAt - a.openedAt)
        .map((pad) => ({
            id: pad.id,
            openedAt: pad.openedAt,
            game: pad.game,
            device: pad.device
        }));
}

/**
 * A phone claims a pad: by its code (any signed-in reader who can see it) or
 * by its id (only the account that opened it). Claiming again by id is how a
 * phone comes back after a reload or a dropped connection, so the account that
 * holds a pad takes it over; nobody else can. Returns the token the phone sends
 * its controls with, or null when there is no such pad or it is taken.
 */
export function claimPad(
    by: { code: string } | { id: string },
    phone: { userId: string; name: string }
): { id: string; token: string; canStop: boolean } | null {
    sweep();
    const pad =
        "code" in by
            ? [...pads.values()].find(
                  (candidate) => candidate.code === by.code && candidate.codeUntil > Date.now()
              )
            : pads.get(by.id);
    if (!pad) return null;
    if ("id" in by && pad.ownerId !== phone.userId) return null;
    if (pad.phone) {
        if (pad.phone.userId !== phone.userId) return null;
        emit(pad.phones, { kind: "taken" });
        pad.phones.clear();
    }
    const token = randomBytes(16).toString("hex");
    pad.phone = { token, userId: phone.userId, name: phone.name };
    // One code, one phone: the one just typed is never taken again
    pad.code = freshCode();
    pad.codeUntil = 0;
    awaitPhone(pad, token);
    emit(pad.hosts, { kind: "phone", connected: true, name: phone.name });
    return { id: pad.id, token, canStop: pad.stop !== null && phone.userId === pad.ownerId };
}

/** Lets go of the pad unless the phone's stream turns up in time. */
function awaitPhone(pad: Pad, token: string) {
    if (pad.gone) clearTimeout(pad.gone);
    pad.gone = setTimeout(() => {
        if (pad.phones.size === 0) releasePad(pad.id, token);
    }, PHONE_GONE_MS);
    pad.gone.unref?.();
}

/** Whether the pad is held, but by another token than this one. */
export function heldElsewhere(id: string, token: string): boolean {
    const held = pads.get(id)?.phone;
    return Boolean(held && held.token !== token);
}

/** The owner's phone takes the game off the screen; false where it may not. */
export function stopFromPhone(id: string, token: string): boolean {
    const pad = phonePad(id, token);
    if (!pad?.stop || pad.phone?.userId !== pad.ownerId) return false;
    pad.stop();
    return true;
}

function phonePad(id: string, token: string): Pad | null {
    const pad = pads.get(id);
    return pad?.phone && pad.phone.token === token ? pad : null;
}

/** A frame of the phone's controls for the game; false when the phone no longer holds the pad. */
export function sendInput(id: string, token: string, frame: PadFrame): boolean {
    const pad = phonePad(id, token);
    if (!pad) return false;
    emit(pad.hosts, { kind: "input", frame });
    return true;
}

/** The phone's WebRTC offer for the game; false when it no longer holds the pad. */
export function sendOffer(id: string, token: string, sdp: string): boolean {
    const pad = phonePad(id, token);
    if (!pad) return false;
    emit(pad.hosts, { kind: "offer", sdp });
    return true;
}

/** The game's answer to it; false when the pad is not the owner's. */
export function sendAnswer(id: string, ownerId: string, sdp: string): boolean {
    const pad = pads.get(id);
    if (!pad || pad.ownerId !== ownerId) return false;
    emit(pad.phones, { kind: "answer", sdp });
    return true;
}

/** The phone lets go of the pad; the game may offer it again. */
export function releasePad(id: string, token: string) {
    const pad = phonePad(id, token);
    if (!pad) return;
    pad.phone = null;
    if (pad.gone) clearTimeout(pad.gone);
    pad.gone = null;
    emit(pad.phones, { kind: "closed" });
    pad.phones.clear();
    emit(pad.hosts, { kind: "phone", connected: false, name: "" });
}

/** A rumble from the game to its phone; false when the pad is not the owner's. */
export function sendRumble(id: string, ownerId: string, rumble: Rumble): boolean {
    const pad = pads.get(id);
    if (!pad || pad.ownerId !== ownerId) return false;
    emit(pad.phones, { kind: "rumble", rumble });
    return true;
}

/** The game listens to its pad. Returns the unsubscribe, or null when the pad is not the owner's. */
export function listenAsHost(
    id: string,
    ownerId: string,
    listener: (event: HostEvent) => void,
    end?: () => void
) {
    const pad = pads.get(id);
    if (!pad || pad.ownerId !== ownerId) return null;
    if (pad.unheard) clearTimeout(pad.unheard);
    pad.unheard = null;
    pad.hosts.add(listener);
    if (end) pad.hostEnds.add(end);
    emit(pad.phones, { kind: "game", listening: true });
    if (pad.phone) listener({ kind: "phone", connected: true, name: pad.phone.name });
    return () => {
        if (end) pad.hostEnds.delete(end);
        if (!pad.hosts.delete(listener) || pad.hosts.size > 0 || pads.get(pad.id) !== pad) return;
        // The game's page is gone, unless its stream comes back in time
        emit(pad.phones, { kind: "game", listening: false });
        pad.unheard = setTimeout(() => {
            if (pad.hosts.size === 0) closePad(pad.id);
        }, PAD_RECONNECT_MS);
        pad.unheard.unref?.();
    };
}

/** The phone listens for rumbles. Returns the unsubscribe, or null when the token does not hold the pad. */
export function listenAsPhone(id: string, token: string, listener: (event: PhoneEvent) => void) {
    const pad = phonePad(id, token);
    if (!pad) return null;
    if (pad.gone) clearTimeout(pad.gone);
    pad.gone = null;
    pad.phones.add(listener);
    listener({ kind: "game", listening: pad.hosts.size > 0 });
    return () => {
        if (!pad.phones.delete(listener) || pad.phones.size > 0) return;
        if (pads.get(pad.id) === pad && pad.phone?.token === token) awaitPhone(pad, token);
    };
}

/** Test seam: forgets every pad. */
export function resetPadsForTests() {
    for (const pad of pads.values()) {
        if (pad.unheard) clearTimeout(pad.unheard);
        if (pad.gone) clearTimeout(pad.gone);
    }
    pads.clear();
}
