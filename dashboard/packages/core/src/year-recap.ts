/**
 * The year in review (/year): when it is offered, what it holds, and which of
 * the six Polaris types a year adds up to.
 *
 * Counts and metadata only. Chat is end-to-end encrypted, so nothing here is, or
 * may become, derived from what a message says.
 */

import { timeZoneOffsetMinutes } from "./time-zones.js";

/** The first year Polaris has a recap for. */
export const FIRST_RECAP_YEAR = 2026;

/** Bumped when what is computed changes, so cached recaps are computed again. */
export const RECAP_VERSION = 1;

/** Fewer recorded things than this in a year is not a story worth telling. */
export const RECAP_MIN_ACTIVITY = 10;

/** The year whose recap is the latest on `now`, or null before the first one. */
export function latestRecapYear(now: Date): number | null {
    const year = now.getUTCMonth() === 11 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
    return year >= FIRST_RECAP_YEAR ? year : null;
}

/** The year being announced right now: December 1 to January 15, else null. */
export function announcedRecapYear(now: Date): number | null {
    const month = now.getUTCMonth();
    if (month !== 11 && !(month === 0 && now.getUTCDate() <= 15)) return null;
    return latestRecapYear(now);
}

/** Midnight on January 1 in `timeZone`, as an instant. */
function newYear(year: number, timeZone: string): Date {
    const wall = Date.UTC(year, 0, 1);
    const near = wall - timeZoneOffsetMinutes(timeZone, new Date(wall)) * 60_000;
    return new Date(wall - timeZoneOffsetMinutes(timeZone, new Date(near)) * 60_000);
}

/** The calendar year as `timeZone` lives it. */
export function recapRange(
    year: number,
    timeZone = "UTC"
): { readonly start: Date; readonly end: Date } {
    return { start: newYear(year, timeZone), end: newYear(year + 1, timeZone) };
}

/** A time zone the database can group by, falling back to UTC. */
export function recapTimeZone(value: unknown): string {
    if (typeof value !== "string" || value.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(value))
        return "UTC";
    try {
        return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
    } catch {
        return "UTC";
    }
}

export interface RecapRanked {
    readonly name: string;
    readonly count: number;
    /** A picture of the thing, where there is one. Added as the answer is served. */
    readonly image?: string | null;
}

/** One person's year. A zero, a null or an empty list is a slide never drawn. */
export interface RecapStats {
    readonly messages: number;
    /** January first; twelve entries. What the messages slide opens into. */
    readonly messagesByMonth: readonly number[];
    readonly busiestDay: { readonly date: string; readonly count: number } | null;
    readonly busiestHour: number | null;
    readonly activeDays: number;
    readonly topChannels: readonly (RecapRanked & {
        readonly kind: string;
        readonly id?: string;
    })[];
    readonly topPeople: readonly (RecapRanked & { readonly id: string })[];
    readonly topReactions: readonly RecapRanked[];
    readonly calls: number;
    readonly callSeconds: number;
    readonly longestCallSeconds: number;
    readonly gameSeconds: number;
    readonly topGames: readonly RecapRanked[];
    readonly arcadeGames: number;
    readonly tasksDone: number;
    readonly busiestTaskMonth: number | null;
    readonly notes: number;
    readonly documents: number;
    readonly mailSent: number;
    readonly events: number;
    readonly deploys: number;
    readonly aiAnswers: number;
    readonly agentRuns: number;
    readonly automationRuns: number;
}

export const EMPTY_RECAP_STATS: RecapStats = {
    messages: 0,
    messagesByMonth: [],
    busiestDay: null,
    busiestHour: null,
    activeDays: 0,
    topChannels: [],
    topPeople: [],
    topReactions: [],
    calls: 0,
    callSeconds: 0,
    longestCallSeconds: 0,
    gameSeconds: 0,
    topGames: [],
    arcadeGames: 0,
    tasksDone: 0,
    busiestTaskMonth: null,
    notes: 0,
    documents: 0,
    mailSent: 0,
    events: 0,
    deploys: 0,
    aiAnswers: 0,
    agentRuns: 0,
    automationRuns: 0
};

/** What the whole instance did: totals only, nothing anybody can be picked out of. */
export interface RecapInstanceStats {
    readonly people: number;
    readonly messages: number;
    readonly callMinutes: number;
    readonly deploys: number;
    readonly blocked: number;
}

export interface RecapTrack {
    readonly name: string;
    readonly artists: string;
    readonly imageUrl: string | null;
    readonly previewUrl: string | null;
}

export interface RecapMusic {
    readonly source: "spotify" | "lastfm";
    readonly tracks: readonly RecapTrack[];
    readonly artists: readonly string[];
    /** Each artist's picture, in the order of `artists`. Absent in recaps kept before it. */
    readonly artistImages?: readonly (string | null)[];
}

export function recapEligible(stats: RecapStats): boolean {
    const total =
        stats.messages +
        stats.tasksDone +
        stats.notes +
        stats.documents +
        stats.mailSent +
        stats.events +
        stats.deploys +
        stats.aiAnswers +
        stats.agentRuns +
        stats.automationRuns +
        stats.calls +
        stats.arcadeGames +
        Math.floor(stats.gameSeconds / 3600);
    return total >= RECAP_MIN_ACTIVITY;
}

export const RECAP_ARCHETYPES = [
    "connector",
    "voice",
    "builder",
    "finisher",
    "player",
    "explorer"
] as const;
export type RecapArchetype = (typeof RECAP_ARCHETYPES)[number];

/** How many of these areas a year has to touch to be an explorer's. */
const AREAS_FOR_EXPLORER = 6;

/**
 * The type a year adds up to. Each score is the year against what a heavy year of
 * that kind looks like, and the highest wins; a year spread thin across many
 * areas, or with nothing that stands out, is an explorer's.
 */
export function recapArchetype(stats: RecapStats): RecapArchetype {
    const scores: readonly (readonly [RecapArchetype, number])[] = [
        ["connector", stats.messages / 3000 + stats.topPeople.length / 30],
        ["voice", stats.callSeconds / (100 * 3600)],
        ["builder", (stats.deploys + stats.agentRuns + stats.automationRuns / 10) / 150],
        ["finisher", (stats.tasksDone + stats.notes + stats.documents) / 250],
        ["player", stats.gameSeconds / (250 * 3600) + stats.arcadeGames / 100]
    ];
    let best: readonly [RecapArchetype, number] = ["explorer", 0];
    for (const score of scores) if (score[1] > best[1]) best = score;
    const areas = [
        stats.messages,
        stats.calls,
        stats.gameSeconds + stats.arcadeGames,
        stats.tasksDone,
        stats.notes + stats.documents,
        stats.mailSent,
        stats.events,
        stats.deploys,
        stats.aiAnswers + stats.agentRuns,
        stats.automationRuns
    ].filter((value) => value > 0).length;
    if (areas >= AREAS_FOR_EXPLORER && best[1] < 0.5) return "explorer";
    return best[0];
}

/** What a year's character wears, each item earned by what was done. */
export const RECAP_ACCESSORIES = ["aura", "headset", "glasses", "cap", "antenna"] as const;
export type RecapAccessory = (typeof RECAP_ACCESSORIES)[number];

export function recapAccessories(stats: RecapStats): RecapAccessory[] {
    const earned: Record<RecapAccessory, boolean> = {
        aura: stats.activeDays >= 50,
        headset: stats.callSeconds >= 10 * 3600,
        glasses: stats.tasksDone + stats.notes + stats.documents >= 25,
        cap: stats.gameSeconds >= 20 * 3600 || stats.arcadeGames >= 10,
        antenna: stats.deploys + stats.agentRuns + stats.automationRuns + stats.aiAnswers >= 25
    };
    return RECAP_ACCESSORIES.filter((item) => earned[item]);
}

/** The profile decoration a type unlocks - an id in `AVATAR_DECORATIONS`. */
export function recapDecorationId(archetype: RecapArchetype): string {
    return `recap-${archetype}`;
}
