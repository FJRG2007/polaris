/**
 * The one place a call's sounds are let through or held back.
 *
 * `call-sounds` knows what each sound is made of; this knows whether it should
 * play. Three things decide it, in this order:
 *
 * - **Quiet device.** A companion carrying a room's audio for another laptop
 *   plays nothing, because the laptop beside it already did.
 * - **Deafened.** Somebody who took the whole call away hears none of it,
 *   chimes included. The two sounds of the deafen press itself still play,
 *   since they are the answer to that press.
 * - **The switch for that sound** (`call-cue-prefs`), Discord's list.
 *
 * And one rule about time: **arrivals and departures share a beat.** A second
 * presence sound inside `PRESENCE_SPACING_MS` of the last one is dropped, so a
 * flaky connection that leaves and comes back, three people walking in
 * together, or the roster settling just after this browser joined, is one
 * chime rather than a burst. Viewers and screens get the same treatment.
 *
 * Who hears what follows Discord: your own mute, deafen and push to talk only
 * you; arrivals, departures and screens everybody in the call, each on their
 * own device; a viewer only the person sharing; your own leave or drop only you.
 *
 * Every sound plays through the call's output device and at its output volume,
 * the same two settings the voices follow.
 */

import type { CallSound } from "@/lib/call-sounds";
import { playCallSound, startRinging } from "@/lib/call-sounds";
import { callCuePrefs, type CallCue, type CallCuePrefs } from "@/lib/call-cue-prefs";
import { OUTPUT_VOLUME_KEY, volumeFor } from "@/app/(app)/chat/call-volumes";

/** The sounds that belong to being in a call. */
export type CueSound = Extract<
    CallSound,
    | "join"
    | "leave"
    | "hangUp"
    | "mute"
    | "unmute"
    | "deafen"
    | "undeafen"
    | "pttOn"
    | "pttOff"
    | "shareOn"
    | "shareOff"
    | "viewerJoin"
    | "viewerLeave"
    | "activityStart"
    | "activityJoin"
    | "activityLeave"
    | "handUp"
>;

/** Which switch governs each sound. */
export const CUE_SWITCH: Readonly<Record<CueSound, CallCue>> = {
    join: "userJoin",
    leave: "userLeave",
    hangUp: "disconnect",
    mute: "mute",
    unmute: "unmute",
    deafen: "deafen",
    undeafen: "undeafen",
    pttOn: "pttActivate",
    pttOff: "pttDeactivate",
    shareOn: "streamStart",
    shareOff: "streamEnd",
    viewerJoin: "viewerJoin",
    viewerLeave: "viewerLeave",
    // A game answers to the switches of a stream: what is put up, and who comes
    // to it
    activityStart: "streamStart",
    activityJoin: "viewerJoin",
    activityLeave: "viewerLeave",
    handUp: "handUp"
};

/** The minimum gap between two arrival or departure sounds. */
export const PRESENCE_SPACING_MS = 1_000;

/** Sounds that share a beat: a second one inside the gap is dropped. */
const BEAT: Partial<Record<CueSound, { group: string; ms: number }>> = {
    join: { group: "presence", ms: PRESENCE_SPACING_MS },
    leave: { group: "presence", ms: PRESENCE_SPACING_MS },
    viewerJoin: { group: "viewer", ms: PRESENCE_SPACING_MS },
    viewerLeave: { group: "viewer", ms: PRESENCE_SPACING_MS },
    shareOn: { group: "share", ms: 500 },
    shareOff: { group: "share", ms: 500 },
    activityStart: { group: "activity", ms: 500 },
    activityJoin: { group: "activity", ms: 500 },
    activityLeave: { group: "activity", ms: 500 }
};

/** What the gate knows about the call this device is in. */
export interface CueContext {
    readonly deafened: boolean;
    /** This device plays nothing for the room - a companion. */
    readonly quiet: boolean;
}

export interface CueInput extends CueContext {
    readonly prefs: CallCuePrefs;
    readonly now: number;
    /** When each beat group last sounded. */
    readonly lastAt: ReadonlyMap<string, number>;
}

/** Whether a sound plays. Pure, so the whole table can be checked. */
export function cueAllowed(sound: CueSound, input: CueInput): boolean {
    if (input.quiet) return false;
    if (input.deafened && sound !== "deafen" && sound !== "undeafen") return false;
    if (!input.prefs[CUE_SWITCH[sound]]) return false;
    const beat = BEAT[sound];
    if (beat) {
        const last = input.lastAt.get(beat.group);
        if (last !== undefined && input.now - last < beat.ms) return false;
    }
    return true;
}

let context: CueContext = { deafened: false, quiet: false };
const lastAt = new Map<string, number>();

/** Told by the call whenever this device's deafen or companion state changes. */
export function setCueContext(next: CueContext): void {
    context = next;
}

/** Play a call sound, if the gate lets it through. Returns whether it did. */
export function playCue(sound: CueSound, now: number = Date.now()): boolean {
    if (!cueAllowed(sound, { ...context, prefs: callCuePrefs(), now, lastAt })) return false;
    const beat = BEAT[sound];
    // The call's output volume, from the headphones' menu, as the voices
    // follow it. The output device is followed by `call-sounds` itself.
    const output = volumeFor(OUTPUT_VOLUME_KEY);
    if (output <= 0) return false;
    if (beat) lastAt.set(beat.group, now);
    if (output === 1) playCallSound(sound);
    else playCallSound(sound, undefined, output);
    return true;
}

/** Start a ring, unless its switch is off. The same stop function either way. */
export function startCueRing(
    name: "ring" | "ringBack" = "ring",
    ...rest: [forMs?: number]
): () => void {
    const prefs = callCuePrefs();
    if (!prefs[name === "ring" ? "incomingRing" : "outgoingRing"]) return () => undefined;
    return rest.length > 0 ? startRinging(name, rest[0]) : startRinging(name);
}

/** Forget every beat. For tests. */
export function resetCueBeats(): void {
    lastAt.clear();
    context = { deafened: false, quiet: false };
}

/**
 * Who started and stopped watching a screen, between two reads of everybody's
 * `watching` list. `watcher` is each viewer's seat and the seats whose screens
 * it has on its stage. Only the given sharer's viewers count, and never the
 * sharer itself.
 */
export function viewerChange(
    before: ReadonlyMap<string, readonly string[]>,
    after: ReadonlyMap<string, readonly string[]>,
    sharer: string
): { joined: number; left: number } {
    const viewers = (watching: ReadonlyMap<string, readonly string[]>) =>
        new Set(
            [...watching]
                .filter(([seat, seats]) => seat !== sharer && seats.includes(sharer))
                .map(([seat]) => seat)
        );
    const was = viewers(before);
    const now = viewers(after);
    let joined = 0;
    let left = 0;
    for (const seat of now) if (!was.has(seat)) joined += 1;
    for (const seat of was) if (!now.has(seat)) left += 1;
    return { joined, left };
}

/** The sound for what one seat's game changed to, between two reads of who
 *  plays what (seat to game), or null for no change. */
export function activityCue(
    before: ReadonlyMap<string, string>,
    after: ReadonlyMap<string, string>,
    seat: string
): "activityStart" | "activityJoin" | "activityLeave" | null {
    const was = before.get(seat);
    const now = after.get(seat);
    if (was === now) return null;
    if (now === undefined) return "activityLeave";
    const running = [...before].some(([other, game]) => other !== seat && game === now);
    return running ? "activityJoin" : "activityStart";
}

/** The `watching` attribute: the seats whose screens this browser watches. */
export const WATCHING = "watching";

/** The attribute's value, from the room's stream keys (`screen:<seat>`). */
export function watchingValue(keys: readonly string[]): string {
    return keys
        .filter((key) => key.startsWith("screen:"))
        .map((key) => key.slice("screen:".length))
        .filter((seat) => seat.length > 0 && !seat.includes(","))
        .sort()
        .join(",");
}

/** The attribute, read back. Bounded: an attribute is anybody's to write. */
export function readWatching(value: string | undefined): readonly string[] {
    if (!value) return [];
    return value.split(",").slice(0, 256).filter((seat) => seat.length > 0 && seat.length <= 200);
}
