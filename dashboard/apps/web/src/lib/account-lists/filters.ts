/**
 * The searches and cuts the account's own lists offer, shared by the screens
 * that draw them and the server actions that answer them, so a cut the screen
 * offers is one the server accepts. Pure and free of the database, so a client
 * component can import it.
 */

import { z } from "zod";

/** The longest search anybody may type. */
export const ACCOUNT_SEARCH_MAX = 120;

/**
 * A search as the lists compare it: trimmed, and every run of whitespace one
 * space, so "  my   phone " finds "my phone". Case is left to the database's
 * case-insensitive match (`like`), and accents are kept, because the stored
 * names keep theirs and a stripped needle would no longer be found in them.
 */
export function normalizeListSearch(raw: string): string {
    return raw.replace(/\s+/g, " ").trim();
}

/** A search as it arrives from the browser: normalized, then held to the limit.
 *  Too long is refused rather than cut, so nobody is shown results for a search
 *  they did not type. */
export const searchSchema = z
    .string()
    .max(ACCOUNT_SEARCH_MAX * 4)
    .transform(normalizeListSearch)
    .pipe(z.string().max(ACCOUNT_SEARCH_MAX));

/** How recently something was last used, as the "last used" cuts offer it. */
export const USED_WITHIN = ["any", "week", "month", "quarter", "never", "stale"] as const;
export type UsedWithin = (typeof USED_WITHIN)[number];

export const PLATFORMS = [
    "all",
    "windows",
    "macos",
    "ios",
    "android",
    "chromeos",
    "linux"
] as const;
export type Platform = (typeof PLATFORMS)[number];

export const PASSKEY_KINDS = ["all", "passkey", "securityKey"] as const;
export const PASSKEY_STATES = ["all", "on", "off"] as const;

export const passkeyListSchema = z.object({
    query: searchSchema,
    filter: z.object({
        kind: z.enum(PASSKEY_KINDS),
        state: z.enum(PASSKEY_STATES),
        used: z.enum(USED_WITHIN),
        platform: z.enum(PLATFORMS)
    })
});

export type PasskeyListParams = z.input<typeof passkeyListSchema>;
export type PasskeyFilter = PasskeyListParams["filter"];

export const PASSKEY_FILTER_ALL: PasskeyFilter = {
    kind: "all",
    state: "all",
    used: "any",
    platform: "all"
};

/** How each system is spelled where a row stores the name itself (`describeDevice`). */
export const PLATFORM_OS_NAME: Record<Exclude<Platform, "all">, string> = {
    windows: "Windows",
    macos: "macOS",
    ios: "iOS",
    android: "Android",
    chromeos: "ChromeOS",
    linux: "Linux"
};

export const blockedDeviceListSchema = z.object({
    query: searchSchema,
    filter: z.object({ platform: z.enum(PLATFORMS) })
});

export type BlockedDeviceListParams = z.input<typeof blockedDeviceListSchema>;
export type BlockedDeviceFilter = BlockedDeviceListParams["filter"];
export const BLOCKED_DEVICE_FILTER_ALL: BlockedDeviceFilter = { platform: "all" };

/** Whether a row is the browser asking, or one of the others. */
export const WHICH_DEVICE = ["all", "current", "other"] as const;
/** When a remembered device was last used to sign in. */
export const SEEN_WITHIN = ["any", "week", "month", "quarter", "stale"] as const;
/** Whether a remembered device's pass runs out within `EXPIRING_SOON_DAYS`. */
export const PASS_EXPIRY = ["all", "soon"] as const;
export const EXPIRING_SOON_DAYS = 7;

export const trustedDeviceListSchema = z.object({
    query: searchSchema,
    filter: z.object({
        which: z.enum(WHICH_DEVICE),
        seen: z.enum(SEEN_WITHIN),
        platform: z.enum(PLATFORMS),
        expiry: z.enum(PASS_EXPIRY)
    })
});

export type TrustedDeviceListParams = z.input<typeof trustedDeviceListSchema>;
export type TrustedDeviceFilter = TrustedDeviceListParams["filter"];
export const TRUSTED_DEVICE_FILTER_ALL: TrustedDeviceFilter = {
    which: "all",
    seen: "any",
    platform: "all",
    expiry: "all"
};

/** The browsers the sessions list can be cut by, as a device's rows name them. */
export const DEVICE_BROWSERS = [
    "all",
    "chrome",
    "edge",
    "firefox",
    "safari",
    "brave",
    "opera"
] as const;
/** The apps the sessions list can be cut by (`device-union` `DeviceApp`). */
export const DEVICE_APPS = [
    "all",
    "browser",
    "desktop",
    "phone",
    "extension",
    "client",
    "cli",
    "terminal",
    "streamdeck",
    "tv",
    "watch",
    "vscode"
] as const;

/** A country cut: "all", or a two-letter code as the device's addresses recorded it. */
export const deviceCountrySchema = z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.string().regex(/^(?:all|[a-z]{2})$/));

export const sessionDeviceListSchema = z.object({
    query: searchSchema,
    filter: z.object({
        which: z.enum(WHICH_DEVICE),
        seen: z.enum(SEEN_WITHIN),
        platform: z.enum(PLATFORMS),
        browser: z.enum(DEVICE_BROWSERS),
        app: z.enum(DEVICE_APPS),
        country: deviceCountrySchema
    })
});

export type SessionDeviceListParams = z.input<typeof sessionDeviceListSchema>;
export type SessionDeviceFilter = SessionDeviceListParams["filter"];
export const SESSION_DEVICE_FILTER_ALL: SessionDeviceFilter = {
    which: "all",
    seen: "any",
    platform: "all",
    browser: "all",
    app: "all",
    country: "all"
};
