/**
 * Which call sounds this device plays, one switch per sound.
 *
 * The list is Discord's (User Settings > Notifications > Sounds), minus the
 * entries for things a Polaris call does not have - being moved between
 * channels, activities, the stage - and plus the raised hand, which Discord
 * does not have. Every switch starts on, as Discord's do, so a fresh device
 * sounds like the call it is.
 *
 * Kept on the device beside the notification sound switch (`notification-sound`)
 * and for the same reason: whether a desk wants a chime on every arrival is
 * about the desk. Anything unreadable in storage reads as the defaults, so a
 * value written by an older or newer version never silences a call.
 */

import { z } from "zod";
import { useSyncExternalStore } from "react";

/** Every switch, in the order the settings screen lists them. */
export const CALL_CUES = [
    "userJoin",
    "userLeave",
    "disconnect",
    "mute",
    "unmute",
    "deafen",
    "undeafen",
    "pttActivate",
    "pttDeactivate",
    "streamStart",
    "streamEnd",
    "viewerJoin",
    "viewerLeave",
    "handUp",
    "incomingRing",
    "outgoingRing"
] as const;

export type CallCue = (typeof CALL_CUES)[number];

export type CallCuePrefs = Readonly<Record<CallCue, boolean>>;

export const DEFAULT_CALL_CUE_PREFS: CallCuePrefs = Object.fromEntries(
    CALL_CUES.map((cue) => [cue, true])
) as Record<CallCue, boolean>;

const STORAGE_KEY = "polaris.call.cues";

/** Raised at the window when a switch moves in this tab. */
export const CALL_CUES_CHANGED = "polaris:call-cues";

/** Only the switches that were turned off are stored, so a switch added later
 *  starts on for everybody, including devices that already chose. */
const storedSchema = z.object({ off: z.array(z.string()).max(64) });

/** A stored value, as the switches. Unreadable reads as the defaults. */
export function parseCallCuePrefs(raw: string | null): CallCuePrefs {
    if (!raw) return DEFAULT_CALL_CUE_PREFS;
    let json: unknown;
    try {
        json = JSON.parse(raw);
    } catch {
        return DEFAULT_CALL_CUE_PREFS;
    }
    const parsed = storedSchema.safeParse(json);
    if (!parsed.success) return DEFAULT_CALL_CUE_PREFS;
    const off = new Set(parsed.data.off);
    return Object.fromEntries(CALL_CUES.map((cue) => [cue, !off.has(cue)])) as Record<
        CallCue,
        boolean
    >;
}

export function serializeCallCuePrefs(prefs: CallCuePrefs): string {
    return JSON.stringify({ off: CALL_CUES.filter((cue) => !prefs[cue]) });
}

let held: { raw: string | null; prefs: CallCuePrefs } | null = null;

function readRaw(): string | null {
    try {
        return window.localStorage.getItem(STORAGE_KEY);
    } catch {
        return held?.raw ?? null;
    }
}

/** The switches in force on this device. Defaults where storage is unreadable. */
export function callCuePrefs(): CallCuePrefs {
    if (typeof window === "undefined") return DEFAULT_CALL_CUE_PREFS;
    const raw = readRaw();
    if (!held || held.raw !== raw) held = { raw, prefs: parseCallCuePrefs(raw) };
    return held.prefs;
}

export function setCallCue(cue: CallCue, on: boolean): void {
    const next = { ...callCuePrefs(), [cue]: on };
    const raw = serializeCallCuePrefs(next);
    held = { raw, prefs: next };
    try {
        window.localStorage.setItem(STORAGE_KEY, raw);
    } catch {
        // Private browsing refuses the write; the choice holds for this visit.
    }
    try {
        window.dispatchEvent(new Event(CALL_CUES_CHANGED));
    } catch {
        // No window to tell.
    }
}

function subscribe(listener: () => void): () => void {
    window.addEventListener(CALL_CUES_CHANGED, listener);
    // Another tab of this browser moved a switch.
    window.addEventListener("storage", listener);
    return () => {
        window.removeEventListener(CALL_CUES_CHANGED, listener);
        window.removeEventListener("storage", listener);
    };
}

/** The switches, following changes made here or in another tab. */
export function useCallCuePrefs(): CallCuePrefs {
    return useSyncExternalStore(subscribe, callCuePrefs, () => DEFAULT_CALL_CUE_PREFS);
}
