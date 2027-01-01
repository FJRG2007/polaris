/**
 * What an administrator sets for every Code machine. Settings with working
 * defaults in code, so an install that never saved them behaves.
 */

import { getSetting } from "@/lib/setting-store";

export const IDLE_PAUSE_KEY = "agents.machines.idlePauseMinutes";
export const SAVED_PER_PERSON_KEY = "agents.machines.savedPerPerson";

export const SHARED_PREVIEWS_KEY = "agents.machines.sharedPreviews";

/** On until an administrator says "off". */
export async function sharedPreviewsOn(): Promise<boolean> {
    return (await getSetting(SHARED_PREVIEWS_KEY).catch(() => null)) !== "off";
}

/** Off until somebody chooses a time: a machine may be serving something its
 *  session shows no sign of. */
export const DEFAULT_IDLE_PAUSE_MINUTES = 0;
export const MOST_HOURS_KEY = "agents.machines.mostHours";
/** A month. */
export const MOST_HOURS_MOST = 31 * 24;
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

/** Hours one session's machine may run; 0 is no limit. */
export async function mostHours(): Promise<number> {
    const stored = await getSetting(MOST_HOURS_KEY).catch(() => null);
    return storedCount(stored, 0, MOST_HOURS_MOST);
}

export async function savedPerPerson(): Promise<number> {
    const stored = await getSetting(SAVED_PER_PERSON_KEY).catch(() => null);
    return storedCount(stored, DEFAULT_SAVED_PER_PERSON, SAVED_PER_PERSON_MOST);
}
