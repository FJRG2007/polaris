import { describe, expect, it } from "vitest";
import { MAX_CODE_LENGTH, NO_SCAN, scanKey, type ScanState } from "@polaris-app/hospitality/src/model/scanner";

/** Feeds keys `gap` ms apart and returns every code read. */
function feed(keys: string[], gap: number, start: ScanState = NO_SCAN, from = 1000) {
    let state = start;
    const codes: string[] = [];
    keys.forEach((key, i) => {
        const next = scanKey(state, key, from + i * gap);
        state = next.state;
        if (next.code !== null) codes.push(next.code);
    });
    return { codes, state };
}

const keys = (text: string) => [...text, "Enter"];

describe("scanKey", () => {
    it("reads a scanner's burst ending in Enter", () => {
        expect(feed(keys("8410000000017"), 8).codes).toEqual(["8410000000017"]);
        expect(feed(["Shift", "T", "A", "P", "-", "0", "1", "Enter"], 12).codes).toEqual(["TAP-01"]);
    });

    it("ignores a person typing, however quick", () => {
        expect(feed(keys("8410000000017"), 90).codes).toEqual([]);
        expect(feed(keys("1234"), 60).codes).toEqual([]);
    });

    it("needs a few characters before it calls it a code", () => {
        expect(feed(keys("12"), 5).codes).toEqual([]);
        expect(feed(["Enter"], 5).codes).toEqual([]);
    });

    it("starts again after a pause, so typed keys before a scan are not part of it", () => {
        const typed = feed(["9", "9"], 200);
        // The typed keys end at 1200; the scan starts half a second later.
        expect(feed(keys("12345678"), 5, typed.state, 1700).codes).toEqual(["12345678"]);
    });

    it("drops a run on a non-character key and on a runaway length", () => {
        expect(feed(["1", "2", "3", "ArrowLeft", "4", "5", "Enter"], 5).codes).toEqual([]);
        expect(feed(keys("1".repeat(MAX_CODE_LENGTH + 1)), 2).codes).toEqual([]);
    });
});
