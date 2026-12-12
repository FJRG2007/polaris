/**
 * Security profiles: three named levels an instance, or one account for itself,
 * can hold sign-in to, instead of a dozen switches nobody compares.
 *
 * Every profile asks for a second factor. What climbs from one to the next is how
 * long anything already proved keeps counting: a remembered browser skipping the
 * second step, a session before it has to sign in again, a confirmation given
 * before a sensitive action. Maximum also asks for a passkey or a security key at
 * sign-in, through the same requirement the instance's own strict mode uses.
 *
 * Off is the default and the absence of a stored value, so an instance that never
 * opens the screen behaves exactly as it did.
 *
 * A profile never ends a session that already exists. Everything it tightens is
 * measured from the moment it was chosen (`since`): sessions opened before that
 * keep the rules they were opened under, and meet the new ones at their next
 * sign-in. That is what makes turning one on safe on a live instance.
 *
 * Pure: the reads and writes live in the auth package and the app.
 */

import { z } from "zod";

export const SECURITY_PROFILES = ["basic", "reinforced", "maximum"] as const;

export type SecurityProfileLevel = (typeof SECURITY_PROFILES)[number];

/** What a screen offers: a profile, or none. */
export const SECURITY_PROFILE_CHOICES = ["off", ...SECURITY_PROFILES] as const;

export type SecurityProfileChoice = (typeof SECURITY_PROFILE_CHOICES)[number];

/** The setting row the instance's profile is stored under. Its own row, so
 *  saving the rest of the instance policy can never reset it. */
export const SECURITY_PROFILE_SETTING_KEY = "security.profile";

/**
 * The setting row saying the instance asks for the second step on every sign-in:
 * "true", or absent. While set, no remembered device skips it - whatever profile
 * is in force, or none. An account can turn the same thing on for itself, never
 * off below the instance.
 */
export const ALWAYS_ASK_SECOND_STEP_SETTING_KEY = "security.alwaysAskSecondStep";

const HOUR_MS = 60 * 60 * 1000;

export interface SecurityProfileRules {
    /** How long "remember this device" lets a browser skip the second step,
     *  counted from when the second step was last answered on it. */
    trustedDeviceMs: number;
    /** How long a session may live before it signs in again. 0 adds no ceiling. */
    sessionMaxMinutes: number;
    /** How long a confirmation before a sensitive action stands. */
    stepUpGrantMs: number;
    /** How long a re-typed password counts before an action that asks for it. */
    reauthMs: number;
    /** Sign-in must use a passkey or a security key. */
    phishingResistant: boolean;
}

/**
 * The three profiles. Basic is what Polaris already does with the second step
 * required, written down; the other two only ever shorten a window or add the
 * key requirement, never lengthen anything.
 */
export const SECURITY_PROFILE_RULES: Record<SecurityProfileLevel, SecurityProfileRules> = {
    basic: {
        trustedDeviceMs: 30 * 24 * HOUR_MS,
        sessionMaxMinutes: 0,
        stepUpGrantMs: 2 * 60 * 1000,
        reauthMs: 5 * 60 * 1000,
        phishingResistant: false
    },
    reinforced: {
        trustedDeviceMs: 7 * 24 * HOUR_MS,
        sessionMaxMinutes: 7 * 24 * 60,
        stepUpGrantMs: 90 * 1000,
        reauthMs: 3 * 60 * 1000,
        phishingResistant: false
    },
    maximum: {
        trustedDeviceMs: 12 * HOUR_MS,
        sessionMaxMinutes: 12 * 60,
        stepUpGrantMs: 60 * 1000,
        reauthMs: 2 * 60 * 1000,
        phishingResistant: true
    }
};

/** A profile in force, and the moment it was chosen. */
export interface ActiveSecurityProfile {
    level: SecurityProfileLevel;
    since: Date;
}

/** The stored instance profile, as the setting row holds it. */
export const storedSecurityProfileSchema = z.object({
    level: z.enum(SECURITY_PROFILES),
    since: z.string().datetime()
});

/** What the admin and account screens send. `alwaysAsk` is optional so a
 *  caller that predates it keeps whatever is stored. */
export const securityProfileChoiceSchema = z.object({
    level: z.enum(SECURITY_PROFILE_CHOICES),
    alwaysAsk: z.boolean().optional()
});

/** Read the stored instance switch total: anything but "true" is off. */
export function parseAlwaysAskSecondStep(value: string | null | undefined): boolean {
    return value === "true";
}

/** How long better-auth lets a remembered device skip the second step with no profile. */
export const DEFAULT_TRUSTED_DEVICE_MS = SECURITY_PROFILE_RULES.basic.trustedDeviceMs;

/**
 * How long "remember this device" lets a browser skip the second step for this
 * account right now: 0 when it always has to ask, the profile's window when one is
 * in force, and better-auth's own otherwise.
 */
export function rememberedDeviceMs(
    profile: ActiveSecurityProfile | null,
    alwaysAsk: boolean
): number {
    if (alwaysAsk) return 0;
    return profile
        ? SECURITY_PROFILE_RULES[profile.level].trustedDeviceMs
        : DEFAULT_TRUSTED_DEVICE_MS;
}

/** Parse a stored value total: anything unreadable is no profile. */
export function parseStoredSecurityProfile(
    value: string | null | undefined
): ActiveSecurityProfile | null {
    if (!value) return null;
    try {
        const parsed = storedSecurityProfileSchema.safeParse(JSON.parse(value));
        return parsed.success
            ? { level: parsed.data.level, since: new Date(parsed.data.since) }
            : null;
    } catch {
        return null;
    }
}

/** An account's own columns as a profile. An unknown level reads as none. */
export function accountSecurityProfile(
    level: string | null | undefined,
    since: Date | null | undefined
): ActiveSecurityProfile | null {
    const parsed = z.enum(SECURITY_PROFILES).safeParse(level);
    return parsed.success && since ? { level: parsed.data, since } : null;
}

/** Off ranks below every profile. */
export function securityProfileRank(level: SecurityProfileChoice | null | undefined): number {
    return SECURITY_PROFILE_CHOICES.indexOf(level ?? "off");
}

/**
 * The profile an account is held to: the stricter of the instance's and its own.
 * Neither can weaken the other. On a tie the earlier `since` wins, since that one
 * has been binding longer.
 */
export function strictestSecurityProfile(
    instance: ActiveSecurityProfile | null,
    account: ActiveSecurityProfile | null
): ActiveSecurityProfile | null {
    if (!instance) return account;
    if (!account) return instance;
    const difference = securityProfileRank(instance.level) - securityProfileRank(account.level);
    if (difference !== 0) return difference > 0 ? instance : account;
    return instance.since <= account.since ? instance : account;
}

/** Whether a session opened at `createdAt` is held to the profile: opened once it was in force. */
export function securityProfileBindsSession(
    profile: ActiveSecurityProfile | null,
    createdAt: Date
): profile is ActiveSecurityProfile {
    return profile !== null && createdAt.getTime() >= profile.since.getTime();
}

/**
 * The session lifetime ceiling in minutes, 0 for none: the account's own, and the
 * profile's for a session it binds, whichever is shorter.
 */
export function sessionCeilingMinutes(
    accountMaxMinutes: number,
    profile: ActiveSecurityProfile | null,
    createdAt: Date
): number {
    const own = accountMaxMinutes > 0 ? accountMaxMinutes : 0;
    if (!securityProfileBindsSession(profile, createdAt)) return own;
    const ceiling = SECURITY_PROFILE_RULES[profile.level].sessionMaxMinutes;
    if (ceiling === 0) return own;
    return own === 0 ? ceiling : Math.min(own, ceiling);
}

/** Whether a remembered browser whose second step was answered at `answeredAt`
 *  has outlived what the profile lets it skip. With `alwaysAsk` every pass has. */
export function trustedPassOutlived(
    profile: ActiveSecurityProfile | null,
    answeredAt: Date,
    now: number = Date.now(),
    alwaysAsk = false
): boolean {
    if (alwaysAsk) return true;
    if (!profile) return false;
    return now - answeredAt.getTime() > SECURITY_PROFILE_RULES[profile.level].trustedDeviceMs;
}

/** A window the profile shortens: the default, or the profile's when shorter. */
export function profileWindowMs(
    profile: ActiveSecurityProfile | null,
    rule: "stepUpGrantMs" | "reauthMs",
    fallback: number
): number {
    if (!profile) return fallback;
    return Math.min(fallback, SECURITY_PROFILE_RULES[profile.level][rule]);
}
