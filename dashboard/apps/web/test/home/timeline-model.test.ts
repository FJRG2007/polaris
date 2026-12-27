/**
 * The arithmetic under the timeline: folding clips into bars, finding the clip
 * that holds a moment, and keeping the window inside what makes sense.
 */

import { describe, expect, it } from "vitest";
import * as model from "@polaris-app/places/src/lib/timeline-model";

const MIN = 60_000;
const HOUR = 60 * MIN;
const clip = (id: string, start: number, end: number, reason = "motion") => ({
    id,
    start,
    end,
    reason
});

describe("mergeSpans", () => {
    it("joins segments written back to back and keeps real gaps", () => {
        const spans = model.mergeSpans(
            [
                clip("a", 0, 5 * MIN, "continuous"),
                clip("b", 5 * MIN + 1000, 10 * MIN, "continuous"),
                clip("c", 20 * MIN, 25 * MIN, "continuous")
            ],
            0,
            HOUR
        );
        expect(spans).toEqual([
            { start: 0, end: 10 * MIN, continuous: true },
            { start: 20 * MIN, end: 25 * MIN, continuous: true }
        ]);
    });

    it("draws a stretch as continuous only when every clip in it was", () => {
        const [span] = model.mergeSpans(
            [clip("a", 0, 5 * MIN, "continuous"), clip("b", 5 * MIN, 6 * MIN, "motion")],
            0,
            HOUR
        );
        expect(span?.continuous).toBe(false);
    });

    it("clamps to the window and drops what lies outside it", () => {
        const spans = model.mergeSpans(
            [
                clip("before", -10 * MIN, -5 * MIN),
                clip("edge", -MIN, 2 * MIN),
                clip("after", 2 * HOUR, 3 * HOUR)
            ],
            0,
            HOUR
        );
        expect(spans).toEqual([{ start: 0, end: 2 * MIN, continuous: false }]);
    });

    it("does not depend on the order it was given", () => {
        const a = clip("a", 0, MIN);
        const b = clip("b", 10 * MIN, 11 * MIN);
        expect(model.mergeSpans([b, a], 0, HOUR)).toEqual(model.mergeSpans([a, b], 0, HOUR));
    });
});

describe("finding a moment", () => {
    const clips = [clip("a", 0, 5 * MIN), clip("b", 10 * MIN, 15 * MIN)];

    it("finds the clip that holds it", () => {
        expect(model.clipAt(clips, 3 * MIN)?.id).toBe("a");
        expect(model.clipAt(clips, 12 * MIN)?.id).toBe("b");
    });

    it("answers null in a gap, and finds where recording resumes", () => {
        expect(model.clipAt(clips, 7 * MIN)).toBeNull();
        expect(model.nextRecording(clips, 7 * MIN)?.id).toBe("b");
        expect(model.nextRecording(clips, 20 * MIN)).toBeNull();
    });

    it("steps to the nearest earlier or later instant", () => {
        expect(model.neighborOf([1, 5, 9], 5, "next")).toBe(9);
        expect(model.neighborOf([1, 5, 9], 5, "previous")).toBe(1);
        expect(model.neighborOf([1, 5, 9], 9, "next")).toBeNull();
    });
});

describe("the window", () => {
    it("never reaches past now", () => {
        const now = 10 * HOUR;
        expect(model.windowAround(now - MIN, HOUR, now)).toEqual({ from: now - HOUR, to: now });
        expect(model.windowAround(5 * HOUR, HOUR, now)).toEqual({
            from: 5 * HOUR - HOUR / 2,
            to: 5 * HOUR + HOUR / 2
        });
    });

    it("zooms around the instant under the cursor and stays inside its bounds", () => {
        const day = { from: 0, to: 24 * HOUR };
        const zoomed = model.zoomAt(day, 0.5, 0.25);
        expect(zoomed).toEqual({ from: 3 * HOUR, to: 15 * HOUR });
        // 06:00 was a quarter of the way along, and still is.
        expect(model.fractionOf(6 * HOUR, zoomed.from, zoomed.to)).toBe(0.25);
        expect(model.zoomAt(day, 2, 0.5)).toEqual(day);
        const smallest = model.zoomAt({ from: 0, to: MIN }, 0.1, 0.5);
        expect(smallest.to - smallest.from).toBe(model.MIN_SCALE);
    });

    it("pans without going further into the future", () => {
        const shown = { from: HOUR, to: 2 * HOUR };
        expect(model.panBy(shown, -HOUR, 3 * HOUR)).toEqual({ from: 0, to: HOUR });
        expect(model.panBy(shown, 5 * HOUR, 3 * HOUR)).toEqual({ from: 2 * HOUR, to: 3 * HOUR });
        expect(model.panBy(shown, HOUR, HOUR)).toEqual(shown);
    });

    it("is a local day, cut off at now for today", () => {
        const noon = new Date(2026, 11, 21, 12, 0, 0).getTime();
        expect(model.dayWindow(noon, noon)).toEqual({
            from: new Date(2026, 11, 21).getTime(),
            to: noon
        });
        expect(model.dayWindow(new Date(2026, 11, 19, 9).getTime(), noon)).toEqual({
            from: new Date(2026, 11, 19).getTime(),
            to: new Date(2026, 11, 20).getTime()
        });
    });

    it("spaces labels so they do not touch", () => {
        expect(model.tickEvery(24 * HOUR, 1100)).toBe(3 * HOUR);
        expect(model.tickEvery(10 * MIN, 1100)).toBe(MIN);
    });

    it("maps instants and positions both ways", () => {
        expect(model.fractionOf(30, 0, 60)).toBe(0.5);
        expect(model.fractionOf(-5, 0, 60)).toBe(0);
        expect(model.instantAt(0.25, 0, 400)).toBe(100);
    });
});

describe("empty lanes", () => {
    it("says recording is off rather than showing a quiet night", () => {
        expect(model.emptyLane("off", [])).toBe("recordingOff");
        expect(model.emptyLane("motion", [])).toBe("nothingInWindow");
        expect(model.emptyLane("motion", [{ start: 0, end: 1, continuous: false }])).toBeNull();
    });
});

describe("date field values", () => {
    it("round-trips through local time", () => {
        const at = new Date(2026, 11, 21, 3, 12).getTime();
        expect(model.toInputValue(at, "datetime")).toBe("2026-12-21T03:12");
        expect(model.toInputValue(at, "date")).toBe("2026-12-21");
        expect(model.fromInputValue("2026-12-21T03:12")).toBe(at);
        expect(model.fromInputValue("2026-12-21")).toBe(new Date(2026, 11, 21).getTime());
        expect(model.fromInputValue("")).toBeNull();
        expect(model.fromInputValue("nonsense")).toBeNull();
    });
});
