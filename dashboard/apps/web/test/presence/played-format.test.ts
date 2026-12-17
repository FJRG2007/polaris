/**
 * Time played, worded for the reader: hours past an hour, minutes under it, in
 * the reader's own language.
 */

import { describe, expect, it } from "vitest";
import { formatPlayed, playedSecondsOf, totalSecondsByGame } from "@/lib/presence-activity/played";

describe("time played", () => {
    it("reads hours with one decimal under ten and whole after", () => {
        expect(formatPlayed(12.5 * 3600, "en-US")).toBe("13 hr");
        expect(formatPlayed(2.5 * 3600, "en-US")).toBe("2.5 hr");
        expect(formatPlayed(1204.3 * 3600, "en-US")).toBe("1,204 hr");
    });

    it("reads minutes under an hour, never zero", () => {
        expect(formatPlayed(90, "en-US")).toBe("2 min");
        expect(formatPlayed(3599, "en-US")).toBe("60 min");
    });

    it("follows the reader's language", () => {
        expect(formatPlayed(2.5 * 3600, "es-ES")).toBe("2,5 h");
    });

    it("drops what is under a minute, and bad numbers", () => {
        expect(playedSecondsOf(59)).toBeNull();
        expect(playedSecondsOf(60)).toBe(60);
        expect(playedSecondsOf(Number.NaN)).toBeNull();
    });

    it("sums one game's rows by name, ignoring case and negatives", () => {
        const total = totalSecondsByGame([
            { name: "Celeste", seconds: 100 },
            { name: "celeste ", seconds: 50 },
            { name: "Hades", seconds: -5 }
        ]);
        expect(total.get("celeste")).toBe(150);
        expect(total.get("hades")).toBe(0);
    });
});
