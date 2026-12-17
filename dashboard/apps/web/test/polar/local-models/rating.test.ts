/**
 * The marketplace's speed judgment: the estimator's own bands as one word,
 * where the weights sit, and a measured figure preferred over an estimate.
 */

import { describe, expect, it } from "vitest";
import { placeOf, rateFit, rateSpeed } from "@/lib/polar/local-models/rating";

describe("rateSpeed", () => {
    it("follows the estimator's speed classes", () => {
        expect(rateSpeed(25)).toBe("fast");
        expect(rateSpeed(24.9)).toBe("usable");
        expect(rateSpeed(10)).toBe("usable");
        expect(rateSpeed(9.9)).toBe("slow");
        expect(rateSpeed(4)).toBe("slow");
        expect(rateSpeed(3.9)).toBe("wont-run");
        expect(rateSpeed(0)).toBe("wont-run");
        expect(rateSpeed(null)).toBe("wont-run");
        expect(rateSpeed(Number.NaN)).toBe("wont-run");
    });
});

describe("placeOf", () => {
    it("names where the weights sit", () => {
        const fit = { tokensPerSecond: 10, memoryFits: true } as const;
        expect(placeOf({ ...fit, verdict: "fits", placement: "gpu" })).toBe("vram");
        expect(placeOf({ ...fit, verdict: "tight", placement: "split" })).toBe("split");
        expect(placeOf({ ...fit, verdict: "tight", placement: "cpu" })).toBe("cpu");
        expect(
            placeOf({ verdict: "no", tokensPerSecond: 0, placement: "cpu", memoryFits: false })
        ).toBe("too-big");
    });

    it("reads an older answer without memoryFits from its verdict", () => {
        expect(placeOf({ verdict: "no", tokensPerSecond: 0 })).toBe("too-big");
        expect(placeOf({ verdict: "fits", tokensPerSecond: 40 })).toBe("cpu");
    });
});

describe("rateFit", () => {
    it("rates an estimate and rounds its figure", () => {
        expect(
            rateFit({ verdict: "fits", tokensPerSecond: 41.6, placement: "gpu", memoryFits: true })
        ).toEqual({ rating: "fast", place: "vram", tokensPerSecond: 42, measured: false });
    });

    it("says won't run, with no figure, when the estimator says no", () => {
        expect(
            rateFit({ verdict: "no", tokensPerSecond: 0, placement: "cpu", memoryFits: false })
        ).toEqual({ rating: "wont-run", place: "too-big", tokensPerSecond: null, measured: false });
        // Fits in memory, but under 4 tokens a second.
        expect(
            rateFit({ verdict: "no", tokensPerSecond: 0, placement: "split", memoryFits: true })
        ).toMatchObject({ rating: "wont-run", place: "split" });
    });

    it("prefers a measured speed and says so", () => {
        expect(
            rateFit(
                { verdict: "fits", tokensPerSecond: 60, placement: "gpu", memoryFits: true },
                12.34
            )
        ).toEqual({ rating: "usable", place: "vram", tokensPerSecond: 12.3, measured: true });
        expect(rateFit(null, 30)).toEqual({
            rating: "fast",
            place: null,
            tokensPerSecond: 30,
            measured: true
        });
    });

    it("has nothing to say without a fit or a measurement", () => {
        expect(rateFit(null)).toBeNull();
        expect(rateFit(null, 0)).toBeNull();
    });
});
