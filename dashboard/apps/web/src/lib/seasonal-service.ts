/**
 * Where the seasonal choices are kept: the operator's switch for the whole
 * deployment, and the pack each account turned off.
 *
 * The deployment's is a setting that is only ever written to say no - absent is
 * on - so an install that predates it decorates like every other, and turning it
 * off is one row. An account's is a nullable column; null follows the defaults
 * in @polaris/core.
 *
 * The calendar - each season's window and whether it runs - is one more setting,
 * holding only what an admin changed: absent is the dates Polaris ships with, so
 * an install that never opened the list keeps them. `seasonCalendar` is the one
 * reader; the frame, the sounds and the game servers all decide by it.
 */

import { cache } from "react";
import * as core from "@polaris/core";
import { prisma } from "@polaris/db";
import { getSetting, setSetting, swapSetting } from "@/lib/setting-store";

const SETTING_KEY = "seasonal.enabled";
const CALENDAR_KEY = "seasonal.calendar";
const NEW_YEAR_KEY = "seasonal.newYear";
const NEW_YEAR_CHIP_KEY = "seasonal.newYearChip";

/** Whether the operator lets seasons show at all on this deployment. */
export const seasonsAllowed = cache(
    async (): Promise<boolean> => (await getSetting(SETTING_KEY)) !== "off"
);

export async function setSeasonsAllowed(allowed: boolean): Promise<void> {
    await setSetting(SETTING_KEY, allowed ? null : "off");
}

/** What an admin changed of the calendar, read back season by season. */
export const seasonOverrides = cache(async (): Promise<core.SeasonOverrides> =>
    core.parseSeasonOverrides(await getSetting(CALENDAR_KEY))
);

/** The calendar every reader decides by: the shipped windows with an admin's
 *  changes on top. */
export const seasonCalendar = cache(async (): Promise<core.SeasonCalendar> =>
    core.resolveSeasonCalendar(await seasonOverrides())
);

/**
 * The season on the server's own date, for the icons a browser fetches by
 * address before any script runs (the tab's first icon, the home-screen and
 * installed-app icons). The page then decides on the reader's calendar, as it
 * does for the rest of the decoration; the two differ at most for the hours
 * between the server's midnight and the reader's.
 */
export const serverSeason = cache(async (): Promise<core.Season | null> => {
    if (!(await seasonsAllowed())) return null;
    return core.seasonOn(new Date(), await seasonCalendar());
});

/** How many times a save reads again after another admin's save landed first. */
const SAVE_ATTEMPTS = 5;

/**
 * Store one season's rule, checked against the calendar as it is when it is
 * written rather than as it was read earlier. A rule that is the defaults is
 * forgotten rather than kept.
 *
 * The stored calendar is one value, so two admins saving different seasons at
 * once would otherwise each write their own copy and one change would be lost
 * - or two windows that overlap would each pass a check made before the other
 * landed. The write only lands if the value is still the one read; whoever
 * loses reads again and is checked again.
 */
export async function saveSeasonRule(
    season: core.Season,
    rule: core.SeasonRule
): Promise<{ calendar: core.SeasonCalendar } | { clash: core.Season }> {
    for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
        const stored = await getSetting(CALENDAR_KEY);
        const overrides: core.SeasonOverrides = { ...core.parseSeasonOverrides(stored) };
        const clash = core.seasonOverlaps(
            { ...core.resolveSeasonCalendar(overrides), [season]: rule },
            season
        )[0];
        if (clash) return { clash };
        const override = core.overrideOf(season, rule);
        if (override) overrides[season] = override;
        else delete overrides[season];
        // "{}" rather than forgetting the key: the swap needs a value to land on,
        // and an empty calendar reads back as the shipped one either way.
        if (await swapSetting(CALENDAR_KEY, stored, JSON.stringify(overrides)))
            return { calendar: core.resolveSeasonCalendar(overrides) };
    }
    throw new Error("seasonal calendar kept changing under the save");
}

/** What an account chose, memoized per request. */
export const getSeasonalChoice = cache(async (userId: string): Promise<core.SeasonalChoice> => {
    const row = await prisma.user.findUnique({ where: { id: userId }, select: { seasonal: true } });
    return core.parseSeasonalPrefs(row?.seasonal);
});

/** What the account remembers about the New Year, beside its packs. */
interface NewYearMarks {
    /** The last year it was greeted for. */
    newYearSeen?: number;
    /** The year whose countdown chip it put away. */
    countdownHidden?: number;
}

const newYearMarks = cache(async (userId: string): Promise<NewYearMarks> => {
    const row = await prisma.user.findUnique({ where: { id: userId }, select: { seasonal: true } });
    try {
        const stored = JSON.parse(row?.seasonal ?? "{}") as Record<string, unknown>;
        const marks: NewYearMarks = {};
        for (const key of ["newYearSeen", "countdownHidden"] as const) {
            const value = stored[key];
            if (typeof value === "number" && Number.isInteger(value) && value) marks[key] = value;
        }
        return marks;
    } catch {
        return {};
    }
});

async function writeSeasonal(userId: string, value: object): Promise<void> {
    await prisma.user.update({
        where: { id: userId },
        data: { seasonal: JSON.stringify(value) }
    });
}

/** Store a choice the caller has already validated. It replaces the packs
 *  turned off, and keeps what the account remembers about the New Year. */
export async function saveSeasonalChoice(
    userId: string,
    choice: core.SeasonalPrefs
): Promise<core.SeasonalChoice> {
    const next: core.SeasonalChoice = { mutedPacks: choice.mutedPacks };
    await writeSeasonal(userId, { ...next, ...(await newYearMarks(userId)) });
    return next;
}

/** The last year this account was greeted for, 0 for never. */
export async function newYearSeenBy(userId: string): Promise<number> {
    return (await newYearMarks(userId)).newYearSeen ?? 0;
}

/** The year whose countdown chip this account put away, 0 for none. */
export async function countdownHiddenBy(userId: string): Promise<number> {
    return (await newYearMarks(userId)).countdownHidden ?? 0;
}

async function saveNewYearMark(userId: string, mark: NewYearMarks): Promise<void> {
    const choice = await getSeasonalChoice(userId);
    const marks = await newYearMarks(userId);
    await writeSeasonal(userId, { ...choice, ...marks, ...mark });
}

export async function saveNewYearSeen(userId: string, year: number): Promise<void> {
    await saveNewYearMark(userId, { newYearSeen: year });
}

/** 0 brings the chip back. */
export async function saveCountdownHidden(userId: string, year: number): Promise<void> {
    await saveNewYearMark(userId, { countdownHidden: year });
}

/** Whether the countdown shows all season long. Only ever written to say no. */
export const newYearChipAllowed = cache(
    async (): Promise<boolean> => (await getSetting(NEW_YEAR_CHIP_KEY)) !== "off"
);

export async function setNewYearChipAllowed(allowed: boolean): Promise<void> {
    await setSetting(NEW_YEAR_CHIP_KEY, allowed ? null : "off");
}

/** The operator's New Year artwork and words, over the shipped ones. */
export const newYearDesign = cache(async (): Promise<core.NewYearDesign> =>
    core.parseNewYearDesign(await getSetting(NEW_YEAR_KEY))
);

export async function saveNewYearDesign(design: core.NewYearDesign): Promise<void> {
    const override = core.newYearOverride(design);
    await setSetting(
        NEW_YEAR_KEY,
        Object.keys(override).length ? JSON.stringify(override) : null
    );
}
