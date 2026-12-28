/**
 * When the New Year counts down and greets, on the reader's own clock, and what
 * the operator may change of how it looks.
 */

import * as core from "../src/new-year.js";
import { afterEach, describe, expect, it } from "vitest";

const zone = process.env.TZ;
afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
});

describe("newYearMoment", () => {
    it("counts down the last ten minutes, then greets through 1 January", () => {
        expect(core.newYearMoment(new Date(2026, 11, 31, 23, 49, 59))).toBeNull();
        expect(core.newYearMoment(new Date(2026, 11, 31, 23, 50))).toEqual({
            phase: "countdown",
            year: 2027,
            remainingMs: core.NEW_YEAR_COUNTDOWN_MS
        });
        const greeting = { phase: "greeting", year: 2027 };
        expect(core.newYearMoment(new Date(2027, 0, 1))).toEqual(greeting);
        expect(core.newYearMoment(new Date(2027, 0, 1, 23, 59))).toEqual(greeting);
        expect(core.newYearMoment(new Date(2027, 0, 2))).toBeNull();
        expect(core.newYearMoment(new Date(2026, 5, 15))).toBeNull();
    });

    it("follows each reader's own midnight", () => {
        // One instant: 23:55 on 31 December in Madrid.
        const instant = new Date("2026-12-31T22:55:00Z");
        const at = (timeZone: string) => {
            process.env.TZ = timeZone;
            return core.newYearMoment(new Date(instant.getTime()));
        };
        expect(at("Europe/Madrid")).toMatchObject({ phase: "countdown", remainingMs: 300_000 });
        expect(at("Asia/Tokyo")).toEqual({ phase: "greeting", year: 2027 });
        expect(at("America/New_York")).toBeNull();
    });
});

describe("the operator's design", () => {
    it("is the shipped one until changed, and keeps only what differs", () => {
        expect(core.parseNewYearDesign(null)).toEqual(core.DEFAULT_NEW_YEAR_DESIGN);
        expect(core.newYearOverride(core.DEFAULT_NEW_YEAR_DESIGN)).toEqual({});
        expect(core.parseNewYearDesign('{"style":"neon","primary":"nonsense"}')).toEqual({
            ...core.DEFAULT_NEW_YEAR_DESIGN,
            style: "neon"
        });
    });

    it("refuses a color nobody could see against the night", () => {
        const check = (primary: string) =>
            core.newYearDesignSchema.safeParse({ ...core.DEFAULT_NEW_YEAR_DESIGN, primary });
        expect(check("#101540").success).toBe(false);
        expect(check("#FFFFFF").success).toBe(true);
        expect(check("red").success).toBe(false);
    });
});
