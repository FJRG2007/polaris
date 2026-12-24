/**
 * Security profiles: five named levels an instance, or one account for itself,
 * can hold sign-in to, instead of a dozen switches nobody compares. An account
 * can also set each rule itself (Custom), never below the instance's profile.
 *
 * Every preset asks for a second factor. What climbs from one to the next is how
 * long anything already proved keeps counting: a remembered browser skipping the
 * second step, a session before it has to sign in again, a confirmation given
 * before a sensitive action. From Maximum up sign-in also asks for a passkey or a
 * security key, through the same requirement the instance's own strict mode uses.
 * Lockdown, the top, remembers no device at all - the second step is asked at
 * every sign-in - and turns on advanced protection: only a passkey opens a new
 * sign-in, no emailed link is sent, and two passkeys are always kept.
 *
 * Levels are stored by key and ranked by their place in `SECURITY_PROFILES`, so a
 * new level is only ever appended: every stored key keeps its meaning.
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

export const SECURITY_PROFILES = [
    "basic",
    "reinforced",
    "maximum",
    "hardened",
    "lockdown"
] as const;

export type SecurityProfileLevel = (typeof SECURITY_PROFILES)[number];

/** What a screen offers: a profile, or none. */
export const SECURITY_PROFILE_CHOICES = ["off", ...SECURITY_PROFILES] as const;

export type SecurityProfileChoice = (typeof SECURITY_PROFILE_CHOICES)[number];

/** The account's own rules, set one by one. Only an account can hold it. */
export const CUSTOM_SECURITY_PROFILE = "custom";

/** What the account screen offers: the instance's choices, and Custom. */
export const ACCOUNT_SECURITY_PROFILE_CHOICES = [
    ...SECURITY_PROFILE_CHOICES,
    CUSTOM_SECURITY_PROFILE
] as const;

export type AccountSecurityProfileChoice = (typeof ACCOUNT_SECURITY_PROFILE_CHOICES)[number];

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
    /** A second factor must be set up. Every preset sets it. */
    secondFactor: boolean;
    /** How long "remember this device" lets a browser skip the second step,
     *  counted from when the second step was last answered on it. 0 remembers
     *  no device: the second step is asked at every sign-in. */
    trustedDeviceMs: number;
    /** How long a session may live before it signs in again. 0 adds no ceiling. */
    sessionMaxMinutes: number;
    /** How long a confirmation before a sensitive action stands. */
    stepUpGrantMs: number;
    /** How long a re-typed password counts before an action that asks for it. */
    reauthMs: number;
    /** Sign-in must use a passkey or a security key. */
    phishingResistant: boolean;
    /** Advanced protection: only a passkey opens a new sign-in, no emailed link
     *  is sent, two passkeys are kept, and leaving it needs a passkey sign-in. */
    advancedProtection: boolean;
}

/** Every rule, in the order the screens list them. */
export const SECURITY_RULE_KEYS = [
    "secondFactor",
    "trustedDeviceMs",
    "sessionMaxMinutes",
    "stepUpGrantMs",
    "reauthMs",
    "phishingResistant",
    "advancedProtection"
] as const satisfies readonly (keyof SecurityProfileRules)[];

export type SecurityRuleKey = (typeof SECURITY_RULE_KEYS)[number];

/**
 * The presets. Basic is what Polaris already does with the second step required,
 * written down; every one above it only ever shortens a window or adds a
 * requirement, never lengthens anything.
 */
export const SECURITY_PROFILE_RULES: Record<SecurityProfileLevel, SecurityProfileRules> = {
    basic: {
        secondFactor: true,
        trustedDeviceMs: 30 * 24 * HOUR_MS,
        sessionMaxMinutes: 0,
        stepUpGrantMs: 2 * 60 * 1000,
        reauthMs: 5 * 60 * 1000,
        phishingResistant: false,
        advancedProtection: false
    },
    reinforced: {
        secondFactor: true,
        trustedDeviceMs: 7 * 24 * HOUR_MS,
        sessionMaxMinutes: 7 * 24 * 60,
        stepUpGrantMs: 90 * 1000,
        reauthMs: 3 * 60 * 1000,
        phishingResistant: false,
        advancedProtection: false
    },
    maximum: {
        secondFactor: true,
        trustedDeviceMs: 12 * HOUR_MS,
        sessionMaxMinutes: 12 * 60,
        stepUpGrantMs: 60 * 1000,
        reauthMs: 2 * 60 * 1000,
        phishingResistant: true,
        advancedProtection: false
    },
    hardened: {
        secondFactor: true,
        trustedDeviceMs: 4 * HOUR_MS,
        sessionMaxMinutes: 8 * 60,
        stepUpGrantMs: 45 * 1000,
        reauthMs: 90 * 1000,
        phishingResistant: true,
        advancedProtection: false
    },
    lockdown: {
        secondFactor: true,
        trustedDeviceMs: 0,
        sessionMaxMinutes: 4 * 60,
        stepUpGrantMs: 30 * 1000,
        reauthMs: 60 * 1000,
        phishingResistant: true,
        advancedProtection: true
    }
};

/** What nobody is held to without a profile: the defaults Polaris has anyway. */
export const NO_PROFILE_RULES: SecurityProfileRules = {
    secondFactor: false,
    trustedDeviceMs: 30 * 24 * HOUR_MS,
    sessionMaxMinutes: 0,
    stepUpGrantMs: 2 * 60 * 1000,
    reauthMs: 5 * 60 * 1000,
    phishingResistant: false,
    advancedProtection: false
};

/**
 * A profile in force, and the moment it was chosen. Custom carries its rules.
 * A merge of the instance's and the account's keeps both sides in `parts`, each
 * with its own `since`, so a session is held only to the sides that bind it.
 */
export type ActiveSecurityProfile =
    | { level: SecurityProfileLevel; since: Date; rules?: undefined; parts?: undefined }
    | {
          level: typeof CUSTOM_SECURITY_PROFILE;
          since: Date;
          rules: SecurityProfileRules;
          parts?: readonly ActiveSecurityProfile[];
      };

/** A preset in force: what the instance holds, since only an account can hold Custom. */
export type PresetSecurityProfile = Extract<ActiveSecurityProfile, { level: SecurityProfileLevel }>;

/** The rules a profile in force sets: the preset's, or the account's own. */
export function securityProfileRules(profile: ActiveSecurityProfile): SecurityProfileRules {
    return profile.rules ?? SECURITY_PROFILE_RULES[profile.level];
}

/** The values Custom offers for each window, loosest last except "no limit". Every
 *  preset's value is among them, so Custom can always start from the one in force. */
export const CUSTOM_RULE_OPTIONS = {
    trustedDeviceMs: [
        0,
        HOUR_MS,
        4 * HOUR_MS,
        12 * HOUR_MS,
        24 * HOUR_MS,
        7 * 24 * HOUR_MS,
        30 * 24 * HOUR_MS
    ],
    sessionMaxMinutes: [60, 4 * 60, 8 * 60, 12 * 60, 24 * 60, 7 * 24 * 60, 0],
    stepUpGrantMs: [30_000, 45_000, 60_000, 90_000, 120_000],
    reauthMs: [60_000, 90_000, 120_000, 180_000, 300_000]
} as const;

export type CustomWindowKey = keyof typeof CUSTOM_RULE_OPTIONS;

const offered = (key: CustomWindowKey) =>
    z
        .number()
        .int()
        .refine((value) => (CUSTOM_RULE_OPTIONS[key] as readonly number[]).includes(value), {
            message: "Pick one of the offered values."
        });

/**
 * The rules an account sets itself under Custom. Each window is one of the
 * offered values; advanced protection only signs in with a passkey, so it needs
 * the passkey requirement as well. Shared by the screen and the server.
 */
export const customSecurityRulesSchema = z
    .object({
        secondFactor: z.boolean(),
        trustedDeviceMs: offered("trustedDeviceMs"),
        sessionMaxMinutes: offered("sessionMaxMinutes"),
        stepUpGrantMs: offered("stepUpGrantMs"),
        reauthMs: offered("reauthMs"),
        phishingResistant: z.boolean(),
        advancedProtection: z.boolean()
    })
    .strict()
    .refine((rules) => !rules.advancedProtection || rules.phishingResistant, {
        path: ["phishingResistant"],
        message: "Advanced protection signs in with a passkey."
    });

/** A session ceiling of 0 is none, the loosest there is. */
const asCeiling = (minutes: number) => (minutes === 0 ? Number.POSITIVE_INFINITY : minutes);

/** Whether `value` is looser than `floor` for one rule. */
function looser(key: SecurityRuleKey, value: number | boolean, floor: number | boolean): boolean {
    if (typeof value === "boolean") return floor === true && value === false;
    if (key === "sessionMaxMinutes") return asCeiling(value) > asCeiling(floor as number);
    return value > (floor as number);
}

/** The rules of `rules` that are looser than `floor`'s. */
export function looserRuleKeys(
    rules: SecurityProfileRules,
    floor: SecurityProfileRules
): SecurityRuleKey[] {
    return SECURITY_RULE_KEYS.filter((key) => looser(key, rules[key], floor[key]));
}

/** Rule by rule, the stricter of the two. */
export function strictestRules(
    a: SecurityProfileRules,
    b: SecurityProfileRules
): SecurityProfileRules {
    const out: SecurityProfileRules = { ...a };
    for (const key of SECURITY_RULE_KEYS) {
        if (looser(key, a[key], b[key])) Object.assign(out, { [key]: b[key] });
    }
    return out;
}

/** The stored instance profile, as the setting row holds it. */
export const storedSecurityProfileSchema = z.object({
    level: z.enum(SECURITY_PROFILES),
    since: z.string().datetime()
});

/** What the admin screen sends. `alwaysAsk` is optional so a caller that
 *  predates it keeps whatever is stored. */
export const securityProfileChoiceSchema = z.object({
    level: z.enum(SECURITY_PROFILE_CHOICES),
    alwaysAsk: z.boolean().optional()
});

/** What the account screen sends: a preset, off, or Custom with its rules. */
export const accountSecurityProfileChoiceSchema = z
    .object({
        level: z.enum(ACCOUNT_SECURITY_PROFILE_CHOICES),
        alwaysAsk: z.boolean().optional(),
        rules: customSecurityRulesSchema.optional()
    })
    .refine(
        (choice) => (choice.level === CUSTOM_SECURITY_PROFILE) === (choice.rules !== undefined),
        { path: ["rules"], message: "Custom carries its rules, and only Custom does." }
    );

/** Read the stored instance switch total: anything but "true" is off. */
export function parseAlwaysAskSecondStep(value: string | null | undefined): boolean {
    return value === "true";
}

/** How long better-auth lets a remembered device skip the second step with no profile. */
export const DEFAULT_TRUSTED_DEVICE_MS = SECURITY_PROFILE_RULES.basic.trustedDeviceMs;

/**
 * How long "remember this device" lets a browser skip the second step for this
 * account right now: 0 when it always has to ask (the switch, or a profile that
 * remembers no device), the profile's window when one is in force, and
 * better-auth's own otherwise.
 */
export function rememberedDeviceMs(
    profile: ActiveSecurityProfile | null,
    alwaysAsk: boolean
): number {
    if (alwaysAsk) return 0;
    return profile ? securityProfileRules(profile).trustedDeviceMs : DEFAULT_TRUSTED_DEVICE_MS;
}

/** Parse a stored value total: anything unreadable is no profile. */
export function parseStoredSecurityProfile(
    value: string | null | undefined
): PresetSecurityProfile | null {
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

/**
 * An account's own columns as a profile. An unknown level reads as none, and so
 * does Custom whose stored rules do not read back.
 */
export function accountSecurityProfile(
    level: string | null | undefined,
    since: Date | null | undefined,
    rules?: unknown
): ActiveSecurityProfile | null {
    if (!since) return null;
    if (level === CUSTOM_SECURITY_PROFILE) {
        const parsed = customSecurityRulesSchema.safeParse(rules);
        return parsed.success
            ? { level: CUSTOM_SECURITY_PROFILE, since, rules: parsed.data }
            : null;
    }
    const parsed = z.enum(SECURITY_PROFILES).safeParse(level);
    return parsed.success ? { level: parsed.data, since } : null;
}

/** Off ranks below every profile. Presets only: Custom is compared rule by rule. */
export function securityProfileRank(level: SecurityProfileChoice | null | undefined): number {
    return SECURITY_PROFILE_CHOICES.indexOf(level ?? "off");
}

/**
 * The profile an account is held to: the stricter of the instance's and its own.
 * Neither can weaken the other. On a tie the earlier `since` wins, since that one
 * has been binding longer. The account's Custom is held rule by rule to the
 * instance's: a rule it set looser than the instance's reads as the instance's.
 */
export function strictestSecurityProfile(
    instance: ActiveSecurityProfile | null,
    account: ActiveSecurityProfile | null
): ActiveSecurityProfile | null {
    if (!instance) return account;
    if (!account) return instance;
    if (account.level === CUSTOM_SECURITY_PROFILE || instance.level === CUSTOM_SECURITY_PROFILE) {
        const parts = [...(instance.parts ?? [instance]), ...(account.parts ?? [account])];
        return {
            level: CUSTOM_SECURITY_PROFILE,
            since: instance.since <= account.since ? instance.since : account.since,
            rules: strictestRules(securityProfileRules(account), securityProfileRules(instance)),
            parts
        };
    }
    const difference = securityProfileRank(instance.level) - securityProfileRank(account.level);
    if (difference !== 0) return difference > 0 ? instance : account;
    return instance.since <= account.since ? instance : account;
}

/**
 * What a session opened at `createdAt` is held to: the profile if it was in force
 * by then, and for a merge only the sides that were, each from its own `since`.
 * Null when nothing binds it.
 */
export function securityProfileForSession(
    profile: ActiveSecurityProfile | null,
    createdAt: Date
): ActiveSecurityProfile | null {
    if (!profile) return null;
    const binds = (part: ActiveSecurityProfile) => createdAt.getTime() >= part.since.getTime();
    if (!profile.parts) return binds(profile) ? profile : null;
    const bound = profile.parts.filter(binds);
    const [only, ...rest] = bound;
    if (!only) return null;
    if (rest.length === 0) return only;
    return {
        level: CUSTOM_SECURITY_PROFILE,
        since: new Date(Math.max(...bound.map((part) => part.since.getTime()))),
        rules: bound.map(securityProfileRules).reduce(strictestRules)
    };
}

/** Whether a session opened at `createdAt` is held to the profile: opened once it was in force. */
export function securityProfileBindsSession(
    profile: ActiveSecurityProfile | null,
    createdAt: Date
): profile is ActiveSecurityProfile {
    return securityProfileForSession(profile, createdAt) !== null;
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
    const bound = securityProfileForSession(profile, createdAt);
    if (!bound) return own;
    const limit = securityProfileRules(bound).sessionMaxMinutes;
    if (limit === 0) return own;
    return own === 0 ? limit : Math.min(own, limit);
}

/**
 * Whether a remembered browser whose second step was answered at `answeredAt`
 * has outlived what the profile lets it skip. With `alwaysAsk`, or under a profile
 * that remembers no device, every pass has - even one minted a moment ago.
 */
export function trustedPassOutlived(
    profile: ActiveSecurityProfile | null,
    answeredAt: Date,
    now: number = Date.now(),
    alwaysAsk = false
): boolean {
    if (alwaysAsk) return true;
    if (!profile) return false;
    const window = securityProfileRules(profile).trustedDeviceMs;
    if (window <= 0) return true;
    return now - answeredAt.getTime() > window;
}

/** A window the profile shortens: the default, or the profile's when shorter. */
export function profileWindowMs(
    profile: ActiveSecurityProfile | null,
    rule: "stepUpGrantMs" | "reauthMs",
    fallback: number
): number {
    if (!profile) return fallback;
    return Math.min(fallback, securityProfileRules(profile)[rule]);
}

/** What the instance requires of every account outside its profile. */
export interface InstanceSecurityDemands {
    /** The instance asks for the second step at every sign-in. */
    alwaysAsk?: boolean;
    /** The instance requires a second factor. */
    secondFactor?: boolean;
    /** The instance requires passkey sign-ins of this account. */
    phishingResistant?: boolean;
}

/**
 * The loosest rules an account's Custom may set: the instance's profile, or no
 * profile's defaults, tightened by what the instance requires outside it.
 */
export function securityProfileFloor(
    instance: ActiveSecurityProfile | null,
    demands: InstanceSecurityDemands = {}
): SecurityProfileRules {
    const floor = { ...(instance ? securityProfileRules(instance) : NO_PROFILE_RULES) };
    if (demands.alwaysAsk) floor.trustedDeviceMs = 0;
    if (demands.secondFactor) floor.secondFactor = true;
    if (demands.phishingResistant) floor.phishingResistant = true;
    return floor;
}

/**
 * What may open a new sign-in, as the screens show it: one rule built from two
 * stored ones. "passkey" is the passkey requirement; "advanced" is advanced
 * protection on top of it (no emailed sign-in link, two passkeys kept). The
 * stored fields stay as they are, so this is only a view of them.
 */
export const NEW_SIGN_IN_LEVELS = ["any", "passkey", "advanced"] as const;

/** The passkeys an account enrolled in advanced protection must always keep. */
export const ADVANCED_PROTECTION_MIN_PASSKEYS = 2;

export type NewSignInLevel = (typeof NEW_SIGN_IN_LEVELS)[number];

export function newSignInLevel(rules: SecurityProfileRules): NewSignInLevel {
    if (rules.advancedProtection) return "advanced";
    return rules.phishingResistant ? "passkey" : "any";
}

/** The rules with what may open a new sign-in set to `level`. */
export function withNewSignInLevel(
    rules: SecurityProfileRules,
    level: NewSignInLevel
): SecurityProfileRules {
    return {
        ...rules,
        secondFactor: rules.secondFactor || rules.phishingResistant,
        phishingResistant: level !== "any",
        advancedProtection: level === "advanced"
    };
}

/**
 * What the account screen shows as chosen, and with which rules: exactly what the
 * account is held to, said with the choices that screen offers. It has no "no
 * profile" and no separate "always ask" switch, so an account that has none, that
 * always asks, or that enrolled in advanced protection on its own reads as Custom
 * with the rules it already has. Nothing is rewritten: this is only how it reads.
 */
export function accountProfileView(input: {
    /** The profile the account is held to, or none. */
    profile: ActiveSecurityProfile | null;
    /** The loosest rules allowed: the instance's profile and policy. */
    floor: SecurityProfileRules;
    /** The account enrolled in advanced protection itself. */
    enrolled: boolean;
    /** The account asks for the second step at every sign-in itself. */
    ownAlwaysAsk: boolean;
}): { level: Exclude<AccountSecurityProfileChoice, "off">; rules: SecurityProfileRules } {
    let rules = input.profile ? securityProfileRules(input.profile) : { ...input.floor };
    let custom = input.profile === null || input.profile.level === CUSTOM_SECURITY_PROFILE;
    if (input.enrolled && !rules.advancedProtection) {
        rules = { ...rules, phishingResistant: true, advancedProtection: true };
        custom = true;
    }
    if (input.ownAlwaysAsk && rules.trustedDeviceMs > 0) {
        rules = { ...rules, trustedDeviceMs: 0 };
        custom = true;
    }
    return {
        level: custom ? CUSTOM_SECURITY_PROFILE : (input.profile!.level as SecurityProfileLevel),
        rules
    };
}
