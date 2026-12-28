import { describe, expect, it } from "vitest";
import { seriesYear } from "@polaris-app/hospitality/src/model/invoices";

describe("the year a series counts in", () => {
    const newYearsEve = Date.parse("2026-12-31T23:30:00Z");

    it("is the one on the venue's clock, not the server's", () => {
        expect(seriesYear({ timeZone: "Europe/Madrid" }, newYearsEve)).toBe(2027);
        expect(seriesYear({ timeZone: "America/New_York" }, newYearsEve)).toBe(2026);
    });

    it("follows the country when the venue set no zone", () => {
        expect(seriesYear({ timeZone: "", country: "JP" }, newYearsEve)).toBe(2027);
    });
});
