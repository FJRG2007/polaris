/**
 * The judgement the marketplace puts beside a local model's speed: one word
 * and a colour (Fast, Usable, Slow, Won't run) and where its weights sit
 * (in graphics memory, partly on the processor, on the processor, too big).
 *
 * The bands are the estimator's own speed classes (`fit.ts`, `core.ModelSpeed`):
 * 25 tokens a second and up reads faster than people do, 10 keeps up with a
 * reader, 4 is a wait, and under that - or no room at all - it does not run
 * in any useful sense. A measured figure is judged by the same bands, so an
 * estimate and a measurement of the same speed read the same.
 *
 * Pure.
 */

import type { Verdict } from "./estimate";
import type * as core from "@polaris/core";

export type SpeedRating = "fast" | "usable" | "slow" | "wont-run";
export type FitPlace = "vram" | "split" | "cpu" | "too-big";

/** Tokens a second at and above which each rating starts: `fit.ts`'s fast, good and slow classes. */
export const RATING_BANDS = { fast: 25, usable: 10, slow: 4 } as const;

/** The badge tone of each rating. */
export const RATING_TONE: Record<SpeedRating, "success" | "primary" | "warning" | "danger"> = {
    fast: "success",
    usable: "primary",
    slow: "warning",
    "wont-run": "danger"
};

/** A speed's rating; null or 0 is "won't run". Pure. */
export function rateSpeed(tokensPerSecond: number | null | undefined): SpeedRating {
    const value = tokensPerSecond ?? 0;
    if (!Number.isFinite(value) || value < RATING_BANDS.slow) return "wont-run";
    if (value >= RATING_BANDS.fast) return "fast";
    if (value >= RATING_BANDS.usable) return "usable";
    return "slow";
}

/** What the estimator said of one model on one machine, as far as the rating needs it. */
export interface RatedFit {
    readonly verdict: Verdict;
    readonly tokensPerSecond: number;
    readonly placement?: core.FitEstimate["placement"];
    /** False when there is no room for it at all; absent from an answer that predates it. */
    readonly memoryFits?: boolean;
}

/** Where the weights sit. Pure. */
export function placeOf(fit: RatedFit): FitPlace {
    const fits = fit.memoryFits ?? fit.verdict !== "no";
    if (!fits) return "too-big";
    if (fit.placement === "gpu") return "vram";
    if (fit.placement === "split") return "split";
    return "cpu";
}

export interface Rating {
    readonly rating: SpeedRating;
    /** Null for a measured speed the estimate cannot place. */
    readonly place: FitPlace | null;
    /** The figure shown; null when there is none to show (too big, or too slow to estimate). */
    readonly tokensPerSecond: number | null;
    readonly measured: boolean;
}

/**
 * The cell's judgement: a measured speed when there is one (the machine's own
 * answers), else the estimate. "No" from the estimator is "won't run" whatever
 * the figure. Pure.
 */
export function rateFit(fit: RatedFit | null, measured: number | null = null): Rating | null {
    if (measured !== null && measured > 0) {
        return {
            rating: rateSpeed(measured),
            place: fit && placeOf(fit) !== "too-big" ? placeOf(fit) : null,
            tokensPerSecond: Math.round(measured * 10) / 10,
            measured: true
        };
    }
    if (!fit) return null;
    const place = placeOf(fit);
    if (fit.verdict === "no" || place === "too-big")
        return { rating: "wont-run", place, tokensPerSecond: null, measured: false };
    return {
        rating: rateSpeed(fit.tokensPerSecond),
        place,
        tokensPerSecond: Math.round(fit.tokensPerSecond),
        measured: false
    };
}
