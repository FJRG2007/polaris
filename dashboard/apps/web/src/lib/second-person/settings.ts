/** Whether this instance asks a second administrator, and how long a request waits. */

import { getSetting, setSetting } from "@/lib/setting-store";
import { SECOND_PERSON_DEFAULTS, secondPersonSchema, type SecondPersonSettings } from "./kinds";

const KEY = "security.second-person";

/**
 * The setting in effect. Nobody having chosen is off; a stored value that cannot
 * be read is on, because only a deliberate, approved change may turn it off.
 */
export async function readSecondPerson(): Promise<SecondPersonSettings> {
    const raw = await getSetting(KEY);
    if (raw === null) return SECOND_PERSON_DEFAULTS;
    try {
        return secondPersonSchema.parse(JSON.parse(raw));
    } catch {
        return { ...SECOND_PERSON_DEFAULTS, enabled: true };
    }
}

export async function writeSecondPerson(settings: SecondPersonSettings): Promise<void> {
    await setSetting(KEY, JSON.stringify(settings));
}
