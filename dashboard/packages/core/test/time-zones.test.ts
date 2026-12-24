import { describe, expect, it } from "vitest";
import {
    detectTimeZone,
    formatUtcOffset,
    searchTimeZones,
    supportedTimeZones,
    timeZoneEntries,
    timeZoneOffsetMinutes
} from "../src/time-zones";

const WINTER = new Date("2026-01-15T12:00:00Z");
const found = (locale: string, query: string) =>
    searchTimeZones(timeZoneEntries(locale, undefined, WINTER), query).map((row) => row.id);

describe("time zone search", () => {
    it.each(["madrid", "Madrid", "spain", "españa", "ESPANA", "europe/madrid"])(
        "finds Europe/Madrid by %s",
        (query) => {
            expect(found("es-ES", query)).toContain("Europe/Madrid");
            expect(found("en-US", query)).toContain("Europe/Madrid");
        }
    );

    it("finds a zone by its country in the reader's language", () => {
        expect(found("es-ES", "estados unidos")).toContain("America/New_York");
        expect(found("en-US", "united states")).toContain("America/New_York");
    });

    it("ranks the city that starts with the search first", () => {
        expect(found("en-US", "madrid")[0]).toBe("Europe/Madrid");
        expect(found("en-US", "new york")[0]).toBe("America/New_York");
    });

    it("finds a zone by its offset", () => {
        expect(found("en-US", "utc+01:00")).toContain("Europe/Madrid");
        expect(found("en-US", "+1")).toContain("Europe/Madrid");
        expect(found("en-US", "utc+01:00")).not.toContain("America/New_York");
    });

    it("keeps the order given for an empty search and finds nothing for nonsense", () => {
        expect(found("en-US", "  ")).toEqual(supportedTimeZones());
        expect(found("en-US", "zzzqqq")).toEqual([]);
    });
});

describe("time zone rows", () => {
    it("carries the country, the city and the offset", () => {
        const [row] = timeZoneEntries("en-US", ["Europe/Madrid"], WINTER);
        expect(row).toMatchObject({
            city: "Madrid",
            country: "ES",
            countryName: "Spain",
            offset: "UTC+01:00"
        });
    });

    it("reads the offset at the time asked", () => {
        expect(timeZoneOffsetMinutes("Europe/Madrid", WINTER)).toBe(60);
        expect(timeZoneOffsetMinutes("Europe/Madrid", new Date("2026-07-15T12:00:00Z"))).toBe(120);
        expect(timeZoneOffsetMinutes("Asia/Kolkata", WINTER)).toBe(330);
        expect(formatUtcOffset(-210)).toBe("UTC-03:30");
        expect(formatUtcOffset(0)).toBe("UTC+00:00");
    });

    it("always lists UTC and detects the runtime's zone", () => {
        expect(supportedTimeZones()).toContain("UTC");
        expect(detectTimeZone()).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
    });
});
