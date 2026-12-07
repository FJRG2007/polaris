"use client";

/**
 * How the soundboard sounds to this listener: whether it plays at all, how
 * loud, how loud each person's sounds are, whose never, and what they played
 * last.
 *
 * Read from this browser, so a sound that lands is played at once with nothing
 * to wait on. The listening half (on, volume, muted, per person) also follows
 * the account across devices, the way Discord syncs its soundboard volume -
 * `soundboard-sync` carries it. They apply to nobody else - muting somebody's
 * sounds here mutes them for this listener only, and the person playing them
 * is not told.
 *
 * Under the `polaris.` prefix, so the button that empties this browser clears
 * them with everything else.
 */

import { useCallback, useEffect, useState } from "react";
import type { SoundListener } from "@/lib/chat/soundboard";
import type { SoundboardSync } from "@/lib/chat/preference-schema";

export const KEY = "polaris.chat.soundboard";

/** Same-tab announcement, since the storage event only reaches other tabs. */
export const SOUNDBOARD_PREFS_CHANGED = "polaris:soundboard-prefs";
const CHANGED = SOUNDBOARD_PREFS_CHANGED;

/** How many recently played sounds are remembered: one row of the picker. */
const RECENT = 8;

/** The most people anybody mutes; a bound so the record cannot grow forever. */
const MUTED_MAX = 500;

/** The most library sound names kept; past it the oldest go. */
const NAMES_MAX = 300;

export interface SoundboardPrefs {
    /** Whether other people's sounds play here at all. Off keeps the volume,
     *  so turning it back on is as loud as it was. */
    readonly enabled: boolean;
    /** Every sound's loudness, 0 to 1, on top of its own. Zero is silence, and
     *  the cue over the player's face still appears - Discord's rule too. */
    readonly volume: number;
    /** Accounts whose sounds this listener never hears. */
    readonly muted: readonly string[];
    /** One person's sounds, 0 to 1, by account, on top of `volume`. Absent is
     *  full; a person set back to full is dropped. */
    readonly people: Readonly<Record<string, number>>;
    /** What this listener played last, newest first, by reference. */
    readonly recent: readonly string[];
    /** The names of sounds from the online library this listener played or
     *  starred, by reference: a star is kept on the account as a reference
     *  only, and the name is what the tile shows. */
    readonly names: Readonly<Record<string, string>>;
}

export const SOUNDBOARD_DEFAULTS: SoundboardPrefs = {
    enabled: true,
    volume: 1,
    muted: [],
    people: {},
    recent: [],
    names: {}
};

/** Long enough for a library reference (`myinstants:` and its slug). */
const REF_MAX = 160;
const NAME_MAX = 120;

function strings(value: unknown, max: number): string[] {
    if (!Array.isArray(value)) return [];
    return value
        .filter((entry): entry is string => typeof entry === "string" && entry.length <= REF_MAX)
        .slice(0, max);
}

function names(value: unknown): Record<string, string> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const kept: Record<string, string> = {};
    for (const [ref, name] of Object.entries(value).slice(-NAMES_MAX)) {
        if (ref.length <= REF_MAX && typeof name === "string" && name.length <= NAME_MAX) kept[ref] = name;
    }
    return kept;
}

/** A 0-to-1 level, or null for anything that is not one. */
function level(value: unknown): number | null {
    if (typeof value !== "number" && typeof value !== "string") return null;
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(1, Math.max(0, number)) : null;
}

function people(value: unknown): Record<string, number> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const kept: Record<string, number> = {};
    for (const [id, raw] of Object.entries(value).slice(-MUTED_MAX)) {
        const volume = level(raw);
        if (id.length <= REF_MAX && volume !== null && volume < 1) kept[id] = volume;
    }
    return kept;
}

export function soundboardPrefs(): SoundboardPrefs {
    if (typeof window === "undefined") return SOUNDBOARD_DEFAULTS;
    try {
        const raw = window.localStorage.getItem(KEY);
        if (!raw) return SOUNDBOARD_DEFAULTS;
        const held = JSON.parse(raw) as Partial<Record<keyof SoundboardPrefs, unknown>>;
        return {
            // Absent on everything stored before the switch existed: on.
            enabled: held.enabled !== false,
            volume: level(held.volume) ?? 1,
            muted: strings(held.muted, MUTED_MAX),
            people: people(held.people),
            recent: strings(held.recent, RECENT),
            names: names(held.names)
        };
    } catch {
        return SOUNDBOARD_DEFAULTS;
    }
}

/** Who made a change: the listener, which the account should hear about, or
 *  the account itself arriving from another device, which it should not. */
export type SoundboardChangeBy = "listener" | "account";

function write(next: SoundboardPrefs, by: SoundboardChangeBy = "listener"): SoundboardPrefs {
    if (typeof window !== "undefined") {
        try {
            window.localStorage.setItem(KEY, JSON.stringify(next));
        } catch {
            // Applies to what is open now; it just will not be remembered.
        }
        window.dispatchEvent(new CustomEvent<SoundboardChangeBy>(CHANGED, { detail: by }));
    }
    return next;
}

export function setSoundboardVolume(volume: number): SoundboardPrefs {
    return write({ ...soundboardPrefs(), volume: level(volume) ?? 1 });
}

/** Play other people's sounds here, or not at all. */
export function setSoundboardEnabled(enabled: boolean): SoundboardPrefs {
    return write({ ...soundboardPrefs(), enabled });
}

/** How loud one person's sounds are here, 0 to 1 on top of the volume. */
export function setPersonSoundVolume(userId: string, volume: number): SoundboardPrefs {
    const prefs = soundboardPrefs();
    const rest = Object.entries(prefs.people).filter(([id]) => id !== userId);
    const value = level(volume) ?? 1;
    const next: [string, number][] = value < 1 ? [...rest, [userId, value]] : rest;
    return write({ ...prefs, people: Object.fromEntries(next.slice(-MUTED_MAX)) });
}

/** The preferences as `playbackVolume` reads them. */
export function soundListener(prefs: SoundboardPrefs = soundboardPrefs()): SoundListener {
    return {
        enabled: prefs.enabled,
        volume: prefs.volume,
        muted: new Set(prefs.muted),
        people: prefs.people
    };
}

/** The half that follows the account: what this listener hears, not what
 *  they played. */
export function syncedSoundboard(prefs: SoundboardPrefs = soundboardPrefs()): SoundboardSync {
    return {
        enabled: prefs.enabled,
        volume: prefs.volume,
        muted: [...prefs.muted],
        people: { ...prefs.people }
    };
}

/** Whether that half is still what nobody has touched. */
export function syncedIsDefault(synced: SoundboardSync): boolean {
    return (
        synced.enabled &&
        synced.volume === 1 &&
        synced.muted.length === 0 &&
        Object.keys(synced.people).length === 0
    );
}

/** Take the account's copy, from another device, as this browser's. */
export function adoptSyncedSoundboard(synced: SoundboardSync): SoundboardPrefs {
    const prefs = soundboardPrefs();
    if (JSON.stringify(syncedSoundboard(prefs)) === JSON.stringify(synced)) return prefs;
    return write(
        {
            ...prefs,
            enabled: synced.enabled,
            volume: level(synced.volume) ?? 1,
            muted: strings(synced.muted, MUTED_MAX),
            people: people(synced.people)
        },
        "account"
    );
}

export function setSoundboardMuted(userId: string, muted: boolean): SoundboardPrefs {
    const prefs = soundboardPrefs();
    const others = prefs.muted.filter((id) => id !== userId);
    return write({ ...prefs, muted: muted ? [userId, ...others].slice(0, MUTED_MAX) : others });
}

/** The names map with this one added last, so the oldest is what falls off. */
function named(prefs: SoundboardPrefs, ref: string, name: string | undefined): Record<string, string> {
    if (!name) return { ...prefs.names };
    const rest = Object.entries(prefs.names).filter(([key]) => key !== ref);
    return Object.fromEntries([...rest, [ref, name.slice(0, NAME_MAX)]].slice(-NAMES_MAX));
}

/** Remember a sound this listener just played, and its name when it has no
 *  other place it is kept (one from the online library). */
export function rememberPlayed(ref: string, name?: string): SoundboardPrefs {
    const prefs = soundboardPrefs();
    return write({
        ...prefs,
        recent: [ref, ...prefs.recent.filter((entry) => entry !== ref)].slice(0, RECENT),
        names: named(prefs, ref, name)
    });
}

/** Remember a library sound's name, for a star given to it. */
export function rememberName(ref: string, name: string): SoundboardPrefs {
    const prefs = soundboardPrefs();
    return write({ ...prefs, names: named(prefs, ref, name) });
}

/** The preferences, followed across this browser's tabs. */
export function useSoundboardPrefs(): SoundboardPrefs {
    // Never read during render: the server has no local storage, and a value
    // that differed between the two would fail hydration.
    const [prefs, setPrefs] = useState<SoundboardPrefs>(SOUNDBOARD_DEFAULTS);
    useEffect(() => {
        const read = () => setPrefs(soundboardPrefs());
        read();
        window.addEventListener(CHANGED, read);
        window.addEventListener("storage", read);
        return () => {
            window.removeEventListener(CHANGED, read);
            window.removeEventListener("storage", read);
        };
    }, []);
    return prefs;
}

/** One person's sound volume, and a way to change it - for a slider. */
export function usePersonSoundVolume(userId: string): [number, (volume: number) => void] {
    const prefs = useSoundboardPrefs();
    const change = useCallback((volume: number) => void setPersonSoundVolume(userId, volume), [userId]);
    return [prefs.people[userId] ?? 1, change];
}

/** The volume, and a way to change it - for a slider. */
export function useSoundboardVolume(): [number, (volume: number) => void] {
    const prefs = useSoundboardPrefs();
    const change = useCallback((volume: number) => void setSoundboardVolume(volume), []);
    return [prefs.volume, change];
}
