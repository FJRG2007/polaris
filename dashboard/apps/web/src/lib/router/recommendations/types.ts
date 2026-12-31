/**
 * What a router recommendation is, as the screen and the notification read it.
 * Client-safe and pure.
 */

export const SEVERITIES = ["high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const RECOMMENDATION_CODES = [
    "noPassword",
    "wanManagement",
    "wanDns",
    "noInputFirewall",
    "defaultAdmin",
    "openProxy",
    "upnp",
    "weakWifi",
    "routerosUpdate",
    "firmwareUpdate",
    "ntpOff",
    "clockWrong",
    "lineDown",
    "filterPaused",
    "diskFull",
    "memoryFull",
    "cleartextServices",
    "noBackup"
] as const;
export type RecommendationCode = (typeof RECOMMENDATION_CODES)[number];

/** Where the reader goes to do it by hand. */
export const HOW_TO_PLACES = [
    "system",
    "dns",
    "internet",
    "networks",
    "connectivity",
    "filter"
] as const;
export type HowToPlace = (typeof HOW_TO_PLACES)[number];

export interface Recommendation {
    /** Stable across scans: what a dismissal and a notification are kept under. */
    readonly id: string;
    readonly code: RecommendationCode;
    readonly severity: Severity;
    /** The services, accounts, networks or ports it is about. */
    readonly names: readonly string[];
    /** Numbers and versions its sentences quote. */
    readonly values: Readonly<Record<string, string>>;
    /** Polaris can do it from here. */
    readonly fixable: boolean;
    readonly place: HowToPlace | null;
}

/** How long a recommendation can be put off, in days. */
export const SNOOZE_DAYS = [7, 30] as const;

/** Most severe first, keeping the order given within one severity. */
export function bySeverity<T>(items: readonly T[], of: (item: T) => Severity): T[] {
    return [...items].sort((a, b) => SEVERITIES.indexOf(of(a)) - SEVERITIES.indexOf(of(b)));
}
