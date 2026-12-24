import * as recap from "./year-recap.js";
import { describe, expect, it } from "vitest";
import { decorationOf } from "./profile-style.js";

const stats = (over: Partial<recap.RecapStats>): recap.RecapStats => ({
    ...recap.EMPTY_RECAP_STATS,
    ...over
});
const day = (iso: string): Date => new Date(`${iso}T12:00:00Z`);

describe("the window", () => {
    it("announces from December 1 to January 15", () => {
        expect(recap.announcedRecapYear(day("2026-11-30"))).toBeNull();
        expect(recap.announcedRecapYear(day("2026-12-01"))).toBe(2026);
        expect(recap.announcedRecapYear(day("2027-01-15"))).toBe(2026);
        expect(recap.announcedRecapYear(day("2027-01-16"))).toBeNull();
    });

    it("keeps the last year reachable after it closes, and none before the first", () => {
        expect(recap.latestRecapYear(day("2027-06-01"))).toBe(2026);
        expect(recap.latestRecapYear(day("2026-06-01"))).toBeNull();
        expect(recap.announcedRecapYear(day("2026-01-02"))).toBeNull();
    });

    it("covers exactly the calendar year", () => {
        const { start, end } = recap.recapRange(2026);
        expect(start.toISOString()).toBe("2026-01-01T00:00:00.000Z");
        expect(end.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    });

    it("follows the reader's own midnight, on either side of UTC", () => {
        const range = (zone: string) =>
            Object.values(recap.recapRange(2026, zone)).map((at) => at.toISOString());
        expect(range("America/New_York")).toEqual([
            "2026-01-01T05:00:00.000Z",
            "2027-01-01T05:00:00.000Z"
        ]);
        expect(range("Pacific/Kiritimati")).toEqual([
            "2025-12-31T10:00:00.000Z",
            "2026-12-31T10:00:00.000Z"
        ]);
    });

    it("falls back to UTC for a time zone that is not one", () => {
        expect(recap.recapTimeZone("Europe/Madrid")).toBe("Europe/Madrid");
        expect(recap.recapTimeZone("'; drop table x")).toBe("UTC");
        expect(recap.recapTimeZone("Nowhere/Here")).toBe("UTC");
        expect(recap.recapTimeZone(undefined)).toBe("UTC");
    });
});

describe("the type", () => {
    it("follows what stands out", () => {
        expect(recap.recapArchetype(stats({ messages: 9000 }))).toBe("connector");
        expect(recap.recapArchetype(stats({ callSeconds: 400 * 3600 }))).toBe("voice");
        expect(recap.recapArchetype(stats({ deploys: 300 }))).toBe("builder");
        expect(recap.recapArchetype(stats({ tasksDone: 500 }))).toBe("finisher");
        expect(recap.recapArchetype(stats({ gameSeconds: 600 * 3600 }))).toBe("player");
    });

    it("is an explorer for an empty year or a thin, wide one", () => {
        expect(recap.recapArchetype(recap.EMPTY_RECAP_STATS)).toBe("explorer");
        const wide = stats({
            messages: 20,
            calls: 1,
            tasksDone: 2,
            notes: 3,
            mailSent: 4,
            events: 5,
            deploys: 1
        });
        expect(recap.recapArchetype(wide)).toBe("explorer");
    });

    it("has a decoration only its owner can unlock", () => {
        for (const type of recap.RECAP_ARCHETYPES) {
            expect(decorationOf(recap.recapDecorationId(type))?.earned).toBe(true);
        }
    });
});

describe("eligibility and accessories", () => {
    it("needs a little of a year", () => {
        expect(recap.recapEligible(recap.EMPTY_RECAP_STATS)).toBe(false);
        expect(recap.recapEligible(stats({ messages: 10 }))).toBe(true);
    });

    it("wears only what was earned", () => {
        expect(recap.recapAccessories(recap.EMPTY_RECAP_STATS)).toEqual([]);
        expect(recap.recapAccessories(stats({ activeDays: 60, callSeconds: 36000 }))).toEqual([
            "aura",
            "headset"
        ]);
    });
});
