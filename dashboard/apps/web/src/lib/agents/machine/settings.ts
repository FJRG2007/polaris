/**
 * What an administrator sets for every Code machine. Settings with working
 * defaults in code, so an install that never saved them behaves.
 */

import { getSetting } from "@/lib/setting-store";

export const IDLE_PAUSE_KEY = "agents.machines.idlePauseMinutes";
export const SHARED_PREVIEWS_KEY = "agents.machines.sharedPreviews";
export const SAVED_PER_PERSON_KEY = "agents.machines.savedPerPerson";

export const DEFAULT_IDLE_PAUSE_MINUTES = 30;
export const DEFAULT_SAVED_PER_PERSON = 5;
export const IDLE_PAUSE_MOST = 7 * 24 * 60;
export const SAVED_PER_PERSON_MOST = 50;

/** A stored whole number within range, else the default. 0 is a real answer. */
export function storedCount(stored: string | null, fallback: number, most: number): number {
    if (stored === null || stored.trim() === "") return fallback;
    const value = Number(stored);
    return Number.isInteger(value) && value >= 0 && value <= most ? value : fallback;
}

/** Minutes a machine sits unused before it pauses; 0 is never. */
export async function idlePauseMinutes(): Promise<number> {
    const stored = await getSetting(IDLE_PAUSE_KEY).catch(() => null);
    return storedCount(stored, DEFAULT_IDLE_PAUSE_MINUTES, IDLE_PAUSE_MOST);
}

export async function savedPerPerson(): Promise<number> {
    const stored = await getSetting(SAVED_PER_PERSON_KEY).catch(() => null);
    return storedCount(stored, DEFAULT_SAVED_PER_PERSON, SAVED_PER_PERSON_MOST);
}

/** On until an administrator turns it off; off when the setting cannot be read. */
export async function sharedPreviewsAllowed(): Promise<boolean> {
    return (await getSetting(SHARED_PREVIEWS_KEY).catch(() => "false")) !== "false";
}
