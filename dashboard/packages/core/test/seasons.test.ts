/**
 * The times of year Polaris dresses up for: the windows Discord published, New
 * Year carved out of winter, and the Lunar New Year from the lunar calendar.
 */

import { describe, expect, it } from "vitest";
import {
    nextSeason,
    packLastDay,
    packOn,
    packKey,
    parseSeasonalPrefs,
    SEASONAL_DEFAULTS,
    seasonalPrefsSchema,
    seasonLastDay,
    seasonOn,
    seasonsOn,
    soundSeasonOn
} from "../src/seasons.js";

const on = (year: number, month: number, day: number) => new Date(year, month - 1, day, 12);

describe("seasonOn", () => {
    it("puts Halloween between 7 October and 2 November, Discord's dates", () => {
        expect(seasonOn(on(2026, 10, 6))).toBeNull();
        expect(seasonOn(on(2026, 10, 7))).toBe("halloween");
        expect(seasonOn(on(2026, 10, 31))).toBe("halloween");
        expect(seasonOn(on(2026, 11, 2))).toBe("halloween");
        expect(seasonOn(on(2026, 11, 3))).toBeNull();
    });

    it("runs winter from 15 November to 9 January, with New Year from 29 December to 2 January", () => {
        expect(seasonOn(on(2026, 11, 14))).toBeNull();
        expect(seasonOn(on(2026, 11, 15))).toBe("winter");
        expect(seasonOn(on(2026, 12, 1))).toBe("winter");
        expect(seasonOn(on(2026, 12, 25))).toBe("winter");
        expect(seasonOn(on(2026, 12, 28))).toBe("winter");
        expect(seasonOn(on(2026, 12, 29))).toBe("newYear");
        expect(seasonOn(on(2026, 12, 31))).toBe("newYear");
        expect(seasonOn(on(2027, 1, 1))).toBe("newYear");
        expect(seasonOn(on(2027, 1, 2))).toBe("newYear");
        expect(seasonOn(on(2027, 1, 3))).toBe("winter");
        expect(seasonOn(on(2027, 1, 9))).toBe("winter");
        expect(seasonOn(on(2027, 1, 10))).toBeNull();
    });

    it("finds the Lunar New Year from the lunar calendar, through the Lantern Festival", () => {
        // 2026's falls on 17 February, 2025's on 29 January.
        expect(seasonOn(on(2026, 2, 16))).toBeNull();
        expect(seasonOn(on(2026, 2, 17))).toBe("lunarNewYear");
        expect(seasonOn(on(2026, 3, 3))).toBe("lunarNewYear");
        expect(seasonOn(on(2026, 3, 4))).toBeNull();
        expect(seasonOn(on(2025, 1, 29))).toBe("lunarNewYear");
    });

    it("is nothing on an ordinary day", () => {
        expect(seasonOn(on(2026, 6, 15))).toBeNull();
    });
});

describe("nextSeason", () => {
    it("names the next one to begin and its first day", () => {
        const next = nextSeason(on(2026, 10, 1));
        expect(next?.season).toBe("halloween");
        expect(next?.from.getMonth()).toBe(9);
        expect(next?.from.getDate()).toBe(7);
    });

    it("skips the one in force", () => {
        expect(nextSeason(on(2026, 12, 20))?.season).toBe("newYear");
        expect(nextSeason(on(2026, 11, 1))?.season).toBe("winter");
    });
});

describe("seasonLastDay", () => {
    it("names the day the season in force ends on", () => {
        const last = seasonLastDay(on(2026, 10, 25));
        expect([last?.getMonth(), last?.getDate()]).toEqual([10, 2]);
        // Winter steps back for New Year, so its first stretch ends the day before.
        expect(seasonLastDay(on(2026, 12, 20))?.getDate()).toBe(28);
        expect(seasonLastDay(on(2026, 6, 1))).toBeNull();
    });
});

describe("the sound packs in force", () => {
    it("names one run of each pack, carried across New Year", () => {
        expect(packOn(on(2026, 10, 9))).toBe("halloween-2026");
        expect(packOn(on(2026, 12, 20))).toBe("winter-2026");
        expect(packOn(on(2026, 12, 31))).toBe("newYear-2026");
        expect(packKey("winter", on(2026, 12, 31))).toBe("winter-2026");
        expect(packKey("newYear", on(2027, 1, 1))).toBe("newYear-2026");
        expect(packOn(on(2027, 1, 9))).toBe("winter-2026");
        expect(packOn(on(2026, 6, 15))).toBeNull();
    });

    it("ends winter's on 9 January, and New Year's on the 2nd", () => {
        const winter = packLastDay(on(2026, 12, 31), undefined, "winter");
        expect([winter?.getFullYear(), winter?.getMonth(), winter?.getDate()]).toEqual([
            2027, 0, 9
        ]);
        const newYear = packLastDay(on(2026, 12, 31));
        expect([newYear?.getFullYear(), newYear?.getMonth(), newYear?.getDate()]).toEqual([
            2027, 0, 2
        ]);
        expect(packLastDay(on(2026, 6, 15))).toBeNull();
    });

    it("plays unless this run was turned off, and comes back for the next", () => {
        expect(soundSeasonOn(on(2026, 10, 9), SEASONAL_DEFAULTS)).toBe("halloween");
        const off = { mutedPacks: ["halloween-2026"] };
        expect(soundSeasonOn(on(2026, 10, 9), off)).toBeNull();
        expect(soundSeasonOn(on(2026, 12, 20), off)).toBe("winter");
        expect(soundSeasonOn(on(2027, 10, 9), off)).toBe("halloween");
    });
});

describe("events that overlap", () => {
    it("has New Year and winter both in force from 29 December to 2 January", () => {
        expect(seasonsOn(on(2026, 12, 28))).toEqual(["winter"]);
        expect(seasonsOn(on(2026, 12, 29))).toEqual(["newYear", "winter"]);
        expect(seasonsOn(on(2026, 12, 31))).toEqual(["newYear", "winter"]);
        expect(seasonsOn(on(2027, 1, 1))).toEqual(["newYear", "winter"]);
        expect(seasonsOn(on(2027, 1, 2))).toEqual(["newYear", "winter"]);
        expect(seasonsOn(on(2027, 1, 3))).toEqual(["winter"]);
    });

    it("turns each pack off on its own", () => {
        const day = on(2026, 12, 31);
        expect(soundSeasonOn(day, { mutedPacks: ["winter-2026"] })).toBe("newYear");
        expect(soundSeasonOn(day, { mutedPacks: ["newYear-2026"] })).toBe("winter");
        expect(soundSeasonOn(day, { mutedPacks: ["winter-2026", "newYear-2026"] })).toBeNull();
    });
});

describe("parseSeasonalPrefs", () => {
    it("plays every pack by default", () => {
        expect(parseSeasonalPrefs(null)).toEqual({ mutedPacks: [] });
    });

    it("reads the packs turned off, the single one kept before included", () => {
        expect(parseSeasonalPrefs('{"mutedPack":"winter-2026"}')).toEqual({
            mutedPacks: ["winter-2026"]
        });
        expect(parseSeasonalPrefs('{"mutedPacks":["newYear-2026"],"newYearSeen":2027}')).toEqual({
            mutedPacks: ["newYear-2026"]
        });
        expect(parseSeasonalPrefs('{"theme":false,"sounds":false}')).toEqual(SEASONAL_DEFAULTS);
        expect(parseSeasonalPrefs("not json")).toEqual(SEASONAL_DEFAULTS);
        expect(parseSeasonalPrefs('{"mutedPack":7}')).toEqual(SEASONAL_DEFAULTS);
    });

    it("accepts only real packs from an account", () => {
        const ok = (input: unknown) => seasonalPrefsSchema.safeParse(input).success;
        expect(ok({ mutedPacks: ["halloween-2026", "newYear-2026"] })).toBe(true);
        expect(ok({ mutedPacks: [] })).toBe(true);
        expect(ok({ mutedPacks: ["x".repeat(5000)] })).toBe(false);
        expect(ok({ mutedPacks: Array(20).fill("winter-2026") })).toBe(false);
        expect(ok({ theme: false })).toBe(false);
    });
});
