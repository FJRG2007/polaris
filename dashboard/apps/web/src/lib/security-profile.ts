/**
 * The security profile, as the dashboard reads and writes it.
 *
 * The rules are in `@polaris/core` and the sign-in hooks read the database through
 * `@polaris/auth`; this is the app's side: one memoized read per request for the
 * session guard, which asks on every navigation, and the writes the admin and
 * account screens make.
 */

import { cache } from "react";
import { readAccountSecurityProfile, revokeEveryTrustedDevice } from "@polaris/auth";
import { getSetting, setSetting } from "@/lib/setting-store";
import {
    ALWAYS_ASK_SECOND_STEP_SETTING_KEY,
    parseAlwaysAskSecondStep,
    parseStoredSecurityProfile,
    SECURITY_PROFILE_RULES,
    SECURITY_PROFILE_SETTING_KEY,
    strictestSecurityProfile,
    type ActiveSecurityProfile,
    type PresetSecurityProfile,
    type SecurityProfileLevel
} from "@polaris/core";

/** The instance's profile, or none. Memoized per request. */
export const getInstanceSecurityProfile = cache(async (): Promise<PresetSecurityProfile | null> =>
    parseStoredSecurityProfile(await getSetting(SECURITY_PROFILE_SETTING_KEY))
);

/** The profile this account is held to. Memoized per request. */
export const securityProfileOf = cache(
    async (userId: string): Promise<ActiveSecurityProfile | null> => {
        const [instance, account] = await Promise.all([
            getInstanceSecurityProfile(),
            readAccountSecurityProfile(userId)
        ]);
        return strictestSecurityProfile(instance, account);
    }
);

/**
 * Set or clear the instance's profile. Choosing the level already in force keeps
 * its `since`, so sessions are not re-measured by a save that changed nothing.
 * A level that remembers no device ends every remembered browser, as the
 * instance's "always ask" does.
 */
export async function setInstanceSecurityProfile(
    level: SecurityProfileLevel | null
): Promise<void> {
    const current = parseStoredSecurityProfile(await getSetting(SECURITY_PROFILE_SETTING_KEY));
    if ((current?.level ?? null) === level) return;
    await setSetting(
        SECURITY_PROFILE_SETTING_KEY,
        level ? JSON.stringify({ level, since: new Date().toISOString() }) : null
    );
    if (level && SECURITY_PROFILE_RULES[level].trustedDeviceMs === 0) {
        await revokeEveryTrustedDevice();
    }
}

/** Whether the instance asks for the second step on every sign-in. Memoized per request. */
export const getInstanceAlwaysAsk = cache(async (): Promise<boolean> =>
    parseAlwaysAskSecondStep(await getSetting(ALWAYS_ASK_SECOND_STEP_SETTING_KEY))
);

/** Turn the instance's "always ask" on or off. Off clears the row. */
export async function setInstanceAlwaysAsk(on: boolean): Promise<void> {
    await setSetting(ALWAYS_ASK_SECOND_STEP_SETTING_KEY, on ? "true" : null);
    // Every account asks from now on, so no browser stays listed as remembered.
    if (on) await revokeEveryTrustedDevice();
}
