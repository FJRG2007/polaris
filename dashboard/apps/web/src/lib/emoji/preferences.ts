/**
 * What the Emoji & Symbols command remembers on this browser: the skin tone,
 * the characters used most recently and the favorites. Kept in localStorage,
 * as Raycast keeps them on the computer; a storage that refuses (private mode,
 * a full quota) leaves the command working without them.
 */

import type { SkinTone } from "./catalog";

const KEY = "polaris:emoji-symbols";
/** Recently used tiles kept, newest first. */
export const MAX_RECENT = 24;
const MAX_FAVORITES = 64;

export interface EmojiPreferences {
    readonly tone: SkinTone;
    /** Base characters (without a tone), newest first. */
    readonly recent: readonly string[];
    readonly favorites: readonly string[];
}

export const NO_PREFERENCES: EmojiPreferences = { tone: 0, recent: [], favorites: [] };

const strings = (value: unknown, max: number): string[] =>
    Array.isArray(value)
        ? value.filter((one): one is string => typeof one === "string" && one.length > 0 && one.length <= 32).slice(0, max)
        : [];

/** Whatever was stored, read as preferences; anything else is none. */
export function readPreferences(): EmojiPreferences {
    try {
        const raw = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as Record<string, unknown> | null;
        if (!raw || typeof raw !== "object") return NO_PREFERENCES;
        const tone = typeof raw.tone === "number" && Number.isInteger(raw.tone) && raw.tone >= 0 && raw.tone <= 5 ? (raw.tone as SkinTone) : 0;
        return { tone, recent: strings(raw.recent, MAX_RECENT), favorites: strings(raw.favorites, MAX_FAVORITES) };
    } catch {
        return NO_PREFERENCES;
    }
}

export function writePreferences(preferences: EmojiPreferences): void {
    try {
        window.localStorage.setItem(KEY, JSON.stringify(preferences));
    } catch {
        // Not remembered; the command still works.
    }
}

/** `char` moved to the front of the recent list. */
export function withRecent(preferences: EmojiPreferences, char: string): EmojiPreferences {
    return { ...preferences, recent: [char, ...preferences.recent.filter((one) => one !== char)].slice(0, MAX_RECENT) };
}

/** `char` added to the favorites, or taken off them when it is one. */
export function toggledFavorite(preferences: EmojiPreferences, char: string): EmojiPreferences {
    const favorites = preferences.favorites.includes(char)
        ? preferences.favorites.filter((one) => one !== char)
        : [...preferences.favorites, char].slice(0, MAX_FAVORITES);
    return { ...preferences, favorites };
}
