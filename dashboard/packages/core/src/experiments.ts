/**
 * Comparing versions of a page: how many people each one was shown to, how many
 * went on to do what the site wants, and whether the difference is more than luck.
 * Shared by the query, the screen and its tests.
 */

/** The event a page sends when it shows somebody a version. */
export const EXPERIMENT_EVENT = "experiment";
export const MAX_EXPERIMENT_VARIANTS = 20;

export interface VariantCount {
    readonly variant: string;
    /** People it was shown to. */
    readonly people: number;
    /** Those of them who reached the goal afterwards. */
    readonly reached: number;
}

/**
 * `early`: too few people, or too few of them reaching the goal, for the numbers
 * to mean anything yet. `same`: enough people, and no difference that luck does
 * not explain.
 */
export type VariantVerdict = "control" | "early" | "same" | "better" | "worse";

export interface VariantResult extends VariantCount {
    /** 0-1. */
    readonly rate: number;
    /** How much more often than the control, as a share of it: 0.1 is 10% more.
     *  Null when the control never reached the goal. */
    readonly lift: number | null;
    readonly verdict: VariantVerdict;
    /** How sure it is that they differ, 0-1. Null for the control and while early. */
    readonly confidence: number | null;
}

/** Below these the normal approximation behind the test does not hold. */
const PEOPLE_LEAST = 100;
const REACHED_LEAST = 5;
const SURE = 0.95;

/** The chance that a normal variable is further from the middle than `z`, both
 *  sides (Abramowitz and Stegun 7.1.26, right to about 1e-7). */
function bothTails(z: number): number {
    const x = Math.abs(z) / Math.SQRT2;
    const t = 1 / (1 + 0.3275911 * x);
    const series =
        ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
        t;
    return Math.min(1, Math.max(0, series * Math.exp(-x * x)));
}

const rateOf = ({ people, reached }: VariantCount) => (people > 0 ? reached / people : 0);

/** Enough people went each way, reaching the goal and not. */
const readable = ({ people, reached }: VariantCount) =>
    people >= PEOPLE_LEAST && reached >= REACHED_LEAST && people - reached >= REACHED_LEAST;

/**
 * Every version against the control: the one named, or the first by name. With
 * several versions each has to be surer (Bonferroni), since the more there are
 * the likelier one looks good by luck.
 */
export function compareVariants(
    counts: readonly VariantCount[],
    control?: string | null
): VariantResult[] {
    const sorted = [...counts].sort((left, right) => left.variant.localeCompare(right.variant));
    const base = sorted.find((entry) => entry.variant === control) ?? sorted[0];
    if (!base) return [];
    const others = sorted.filter((entry) => entry !== base);
    const against = (entry: VariantCount): VariantResult => {
        const rate = rateOf(entry);
        const from = rateOf(base);
        const lift = from > 0 ? rate / from - 1 : null;
        if (!readable(entry) || !readable(base))
            return { ...entry, rate, lift, verdict: "early", confidence: null };
        const pooled = (entry.reached + base.reached) / (entry.people + base.people);
        const spread = Math.sqrt(pooled * (1 - pooled) * (1 / entry.people + 1 / base.people));
        const luck = Math.min(1, bothTails((rate - from) / spread) * others.length);
        const confidence = 1 - luck;
        const verdict = confidence < SURE ? "same" : rate > from ? "better" : "worse";
        return { ...entry, rate, lift, verdict, confidence };
    };
    return [
        { ...base, rate: rateOf(base), lift: null, verdict: "control", confidence: null },
        ...others.map(against)
    ];
}
