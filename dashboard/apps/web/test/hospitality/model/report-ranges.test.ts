/**
 * The days a sales report covers, on the venue's clock: a check closed at
 * half past midnight in Sevilla is the next day's even though the server's
 * UTC clock still says the day before, a day that changes the clocks is 23 or
 * 25 hours, and the comparison never sets a morning against a whole day.
 */

import { describe, expect, it } from "vitest";
import {
    MAX_RANGE_DAYS,
    DAY_ENDS_AT,
    addDays,
    businessDay,
    dayStart,
    daysOf,
    localDay,
    reportInput,
    resolveRange
} from "@polaris-app/hospitality/src/model/report-ranges";
import { venueZone } from "@polaris-app/hospitality/src/model/availability";

const MADRID = "Europe/Madrid";
const HOUR = 3_600_000;

const inRange = (at: string, range: { start: Date; end: Date }) => {
    const time = Date.parse(at);
    return time >= range.start.getTime() && time < range.end.getTime();
};

describe("a report's days on the venue's clock", () => {
    it("starts today at the venue's midnight, not the server's", () => {
        // 00:30 on 16 July in Sevilla is still 15 July in UTC.
        const range = resolveRange({ preset: "today" }, MADRID, new Date("2026-07-15T22:30:00Z"));
        expect(range.from).toBe("2026-07-16");
        expect(range.to).toBe("2026-07-16");
        expect(range.start.toISOString()).toBe("2026-07-15T22:00:00.000Z");
        expect(range.end.toISOString()).toBe("2026-07-16T22:00:00.000Z");
        expect(range.partial).toBe(true);
    });

    it("puts a check closed just before midnight and one just after on different days", () => {
        const range = resolveRange({ preset: "custom", from: "2026-07-15", to: "2026-07-15" }, MADRID, new Date("2026-08-01T10:00:00Z"));
        // 23:59 local on the 15th, and 00:01 local on the 16th.
        expect(inRange("2026-07-15T21:59:00Z", range)).toBe(true);
        expect(inRange("2026-07-15T22:01:00Z", range)).toBe(false);
        // 00:30 local on the 15th is the 14th in UTC, and belongs to the 15th.
        expect(inRange("2026-07-14T22:30:00Z", range)).toBe(true);
        expect(localDay(new Date("2026-07-14T22:30:00Z"), MADRID)).toBe("2026-07-15");
    });

    it("keeps a range across midnight whole: a late night is in the range of its days", () => {
        const range = resolveRange({ preset: "custom", from: "2026-07-17", to: "2026-07-18" }, MADRID, new Date("2026-08-01T10:00:00Z"));
        expect(range.days).toBe(2);
        // 02:00 local on Saturday the 18th, a Friday night that ran late.
        expect(inRange("2026-07-18T00:00:00Z", range)).toBe(true);
        expect(range.end.getTime() - range.start.getTime()).toBe(48 * HOUR);
    });

    it("gives the spring change 23 hours and the autumn one 25", () => {
        expect(dayStart("2026-03-30", MADRID).getTime() - dayStart("2026-03-29", MADRID).getTime()).toBe(23 * HOUR);
        expect(dayStart("2026-10-26", MADRID).getTime() - dayStart("2026-10-25", MADRID).getTime()).toBe(25 * HOUR);
        expect(dayStart("2026-03-29", MADRID).toISOString()).toBe("2026-03-28T23:00:00.000Z");
        expect(dayStart("2026-03-30", MADRID).toISOString()).toBe("2026-03-29T22:00:00.000Z");
    });

    it("counts the Canaries an hour behind the mainland, and New York on its own clock", () => {
        expect(dayStart("2026-07-15", "Atlantic/Canary").toISOString()).toBe("2026-07-14T23:00:00.000Z");
        expect(dayStart("2026-07-15", "America/New_York").toISOString()).toBe("2026-07-15T04:00:00.000Z");
        expect(dayStart("2026-01-15", "America/New_York").toISOString()).toBe("2026-01-15T05:00:00.000Z");
    });

    it("finds the first hour of a day whose midnight the clocks skip", () => {
        // Santiago de Chile moves from 00:00 to 01:00 on the first Sunday of September.
        const start = dayStart("2026-09-06", "America/Santiago");
        expect(localDay(start, "America/Santiago")).toBe("2026-09-06");
        expect(localDay(start.getTime() - 1, "America/Santiago")).toBe("2026-09-05");
    });

    it("resolves every preset from the same today", () => {
        const now = new Date("2026-01-10T12:00:00Z");
        expect(resolveRange({ preset: "yesterday" }, MADRID, now)).toMatchObject({ from: "2026-01-09", to: "2026-01-09", partial: false });
        expect(resolveRange({ preset: "last7" }, MADRID, now)).toMatchObject({ from: "2026-01-04", to: "2026-01-10", days: 7 });
        expect(resolveRange({ preset: "last30" }, MADRID, now)).toMatchObject({ from: "2025-12-12", to: "2026-01-10", days: 30 });
        expect(resolveRange({ preset: "thisMonth" }, MADRID, now)).toMatchObject({ from: "2026-01-01", to: "2026-01-10" });
        expect(resolveRange({ preset: "lastMonth" }, MADRID, now)).toMatchObject({ from: "2025-12-01", to: "2025-12-31", days: 31, partial: false });
        expect(resolveRange({ preset: "lastMonth" }, MADRID, new Date("2026-03-15T12:00:00Z"))).toMatchObject({ from: "2026-02-01", to: "2026-02-28" });
    });

    it("compares one day with the same weekday a week earlier, cut at the same hour while it runs", () => {
        // Friday 2026-07-17 at 21:00 in Sevilla.
        const now = new Date("2026-07-17T19:00:00Z");
        const range = resolveRange({ preset: "today" }, MADRID, now);
        expect(range.compare).toBe("week");
        expect(range.previous.from).toBe("2026-07-10");
        expect(range.previous.start.toISOString()).toBe("2026-07-09T22:00:00.000Z");
        expect(range.previous.end.toISOString()).toBe("2026-07-10T19:00:00.000Z");
    });

    it("compares a finished range with the same number of days just before it", () => {
        const range = resolveRange({ preset: "custom", from: "2026-07-01", to: "2026-07-07" }, MADRID, new Date("2026-08-01T10:00:00Z"));
        expect(range.compare).toBe("period");
        expect(range.previous).toMatchObject({ from: "2026-06-24", to: "2026-06-30" });
        expect(range.previous.end.getTime()).toBe(range.start.getTime());
    });

    it("puts a custom range the right way round and never longer than a year and a day", () => {
        const now = new Date("2026-08-01T10:00:00Z");
        expect(resolveRange({ preset: "custom", from: "2026-07-07", to: "2026-07-01" }, MADRID, now)).toMatchObject({ from: "2026-07-01", to: "2026-07-07" });
        const long = resolveRange({ preset: "custom", from: "2020-01-01", to: "2026-01-01" }, MADRID, now);
        expect(long.days).toBe(MAX_RANGE_DAYS);
        expect(daysOf(long)).toHaveLength(MAX_RANGE_DAYS);
        expect(daysOf({ from: "2026-02-27", to: "2026-03-01" })).toEqual(["2026-02-27", "2026-02-28", "2026-03-01"]);
        expect(addDays("2024-02-28", 1)).toBe("2024-02-29");
    });
});

describe("the report's input", () => {
    const venueId = "0196f1d2-0000-7000-8000-0000000000a1";

    it("takes a preset alone, and a custom range only with both days", () => {
        expect(reportInput.safeParse({ venueId, preset: "last7" }).success).toBe(true);
        expect(reportInput.safeParse({}).data).toMatchObject({ venueId: null, preset: "today" });
        expect(reportInput.safeParse({ preset: "custom", from: "2026-07-01" }).success).toBe(false);
        expect(reportInput.safeParse({ preset: "custom", from: "2026-07-01", to: "2026-07-31" }).success).toBe(true);
    });

    it("refuses a day that does not exist, a range backwards and one over a year", () => {
        expect(reportInput.safeParse({ preset: "custom", from: "2026-02-30", to: "2026-03-01" }).success).toBe(false);
        expect(reportInput.safeParse({ preset: "custom", from: "2026-07-02", to: "2026-07-01" }).success).toBe(false);
        expect(reportInput.safeParse({ preset: "custom", from: "2025-01-01", to: "2026-01-02" }).success).toBe(false);
        expect(reportInput.safeParse({ preset: "custom", from: "2025-01-01", to: "2026-01-01" }).success).toBe(true);
        expect(reportInput.safeParse({ preset: "week" }).success).toBe(false);
        expect(reportInput.safeParse({ venueId: "1; DROP TABLE x" }).success).toBe(false);
    });
});

describe("the zone a venue's days are counted in", () => {
    it("is the venue's own, then its country's, then the reader's, then UTC", () => {
        expect(venueZone({ timeZone: "Atlantic/Canary", country: "ES" })).toBe("Atlantic/Canary");
        expect(venueZone({ timeZone: "", country: "ES" }, "America/New_York")).toBe(MADRID);
        expect(venueZone({ timeZone: "Not/AZone", country: "ES-CN" })).toBe("Atlantic/Canary");
        expect(venueZone({ country: "" }, "America/New_York")).toBe("America/New_York");
        expect(venueZone({ country: "" }, "nonsense")).toBe("UTC");
    });
});

describe("a business day that runs past midnight", () => {
    const iso = (d: Date) => d.toISOString();

    it("ends at 06:00 unless the venue says otherwise", () => {
        expect(DAY_ENDS_AT).toBe(360);
    });

    it("counts the 02:00 round for the night it was served, and 06:30 for the new day", () => {
        // Saturday 18 July: 02:00 in Sevilla is 00:00 UTC, 05:59 is 03:59 UTC, 06:30 is 04:30 UTC.
        expect(businessDay(new Date("2026-07-18T00:00:00Z"), MADRID, DAY_ENDS_AT)).toBe("2026-07-17");
        expect(businessDay(new Date("2026-07-18T03:59:59Z"), MADRID, DAY_ENDS_AT)).toBe("2026-07-17");
        expect(businessDay(new Date("2026-07-18T04:00:00Z"), MADRID, DAY_ENDS_AT)).toBe("2026-07-18");
        // Midnight is the calendar day.
        expect(businessDay(new Date("2026-07-18T00:00:00Z"), MADRID, 0)).toBe("2026-07-18");
    });

    it("keeps 'today' on the night before until the day ends, and compares it with the same night a week earlier", () => {
        // 03:00 on Saturday in Sevilla: still Friday's business day.
        const now = new Date("2026-07-18T01:00:00Z");
        const range = resolveRange({ preset: "today" }, MADRID, now, DAY_ENDS_AT);
        expect(range).toMatchObject({ from: "2026-07-17", to: "2026-07-17", dayEndsAt: 360, partial: true, compare: "week" });
        expect(iso(range.start)).toBe("2026-07-17T04:00:00.000Z");
        expect(iso(range.end)).toBe("2026-07-18T04:00:00.000Z");
        expect(iso(range.previous.start)).toBe("2026-07-10T04:00:00.000Z");
        // 21 hours into the night, both of them.
        expect(iso(range.previous.end)).toBe("2026-07-11T01:00:00.000Z");
        expect(inRange("2026-07-18T00:30:00Z", range)).toBe(true);
        const yesterday = resolveRange({ preset: "yesterday" }, MADRID, now, DAY_ENDS_AT);
        expect(yesterday.from).toBe("2026-07-16");
    });

    it("gives the business day that changes the clocks 23 or 25 hours, still ending at 06:00 on the wall", () => {
        // Spring: Madrid goes from 02:00 to 03:00 on 29 March 2026.
        const spring = resolveRange({ preset: "custom", from: "2026-03-28", to: "2026-03-28" }, MADRID, new Date("2026-04-10T12:00:00Z"), DAY_ENDS_AT);
        expect(iso(spring.start)).toBe("2026-03-28T05:00:00.000Z");
        expect(iso(spring.end)).toBe("2026-03-29T04:00:00.000Z");
        expect((spring.end.getTime() - spring.start.getTime()) / HOUR).toBe(23);
        // Autumn: from 03:00 back to 02:00 on 25 October 2026.
        const autumn = resolveRange({ preset: "custom", from: "2026-10-24", to: "2026-10-24" }, MADRID, new Date("2026-11-10T12:00:00Z"), DAY_ENDS_AT);
        expect(iso(autumn.start)).toBe("2026-10-24T04:00:00.000Z");
        expect(iso(autumn.end)).toBe("2026-10-25T05:00:00.000Z");
        expect((autumn.end.getTime() - autumn.start.getTime()) / HOUR).toBe(25);
        // A check at 03:30 on the night the clocks went back is still Saturday's.
        expect(businessDay(new Date("2026-10-25T02:30:00Z"), MADRID, DAY_ENDS_AT)).toBe("2026-10-24");
    });

    it("starts a day whose end the clocks skip at the first time that exists, and one they repeat at the first pass", () => {
        // 02:30 does not exist on 29 March in Madrid: the day starts at 03:00 CEST.
        expect(iso(dayStart("2026-03-29", MADRID, 150))).toBe("2026-03-29T01:00:00.000Z");
        expect(businessDay(new Date("2026-03-29T00:59:59Z"), MADRID, 150)).toBe("2026-03-28");
        expect(businessDay(new Date("2026-03-29T01:00:00Z"), MADRID, 150)).toBe("2026-03-29");
        // 02:30 happens twice on 25 October: the first one.
        expect(iso(dayStart("2026-10-25", MADRID, 150))).toBe("2026-10-25T00:30:00.000Z");
    });

    it("treats a day end it cannot read as midnight", () => {
        expect(iso(dayStart("2026-07-17", MADRID, Number.NaN))).toBe(iso(dayStart("2026-07-17", MADRID)));
        expect(resolveRange({ preset: "today" }, MADRID, new Date("2026-07-17T19:00:00Z"), 5000).dayEndsAt).toBe(0);
    });
});
