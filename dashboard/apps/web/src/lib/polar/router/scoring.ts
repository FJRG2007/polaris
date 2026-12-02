/**
 * How a routing profile orders the models it may answer with: a score per
 * model built from what it can do, what it costs, how much room its keys have,
 * and - live - how often it answered and how fast.
 *
 * Reliability is a Thompson-sampling bandit (the approach most LLM gateways
 * take): each model's chance of answering is a Beta
 * posterior over its successes and failures, and a call ranks by a sample from
 * it rather than by its mean. A model that has answered well keeps winning,
 * and one with little evidence still gets asked now and then, so a provider
 * that recovered is noticed without anybody resetting anything.
 *
 * Two things keep the order from jumping about on thin evidence:
 *
 * - Live parts count in proportion to the evidence (`confidence`): with none,
 *   a model's reliability and speed are read as average.
 * - Every candidate arrives with a place - the order the person wrote, or the
 *   order Automatic's rules gave for this turn - and that place is part of the
 *   score (`prior`). `custom` is that place alone; `balanced` over Automatic's
 *   candidates adds only the live parts to it, since the rules already weigh
 *   what a model can do against what it costs for the kind of turn.
 *
 * Pure: the random source is passed in, so a test can seed it.
 */

import type { RouteStrategy } from "@/lib/polar/routing";

/** What the router has seen of one model on one provider. */
export interface ModelStats {
    successes: number;
    /** Failures that say something about the model: an outage, a busy model,
     *  a stream that broke. A refused key or an empty account is the key's. */
    failures: number;
    /** Median time to a complete answer, in ms; null when never timed. */
    latencyMs: number | null;
    /** Median time to the first piece of the answer, in ms. */
    ttftMs: number | null;
}

export const NO_STATS: ModelStats = { successes: 0, failures: 0, latencyMs: null, ttftMs: null };

/** What a candidate is, as far as ranking goes. */
export interface Candidate {
    provider: string;
    model: string;
    contextTokens: number;
    reasoning: boolean;
    tools: boolean;
    vision: boolean;
    /** Price per million tokens in and out; null when unknown. */
    costInput: number | null;
    costOutput: number | null;
    free: boolean;
    /** 0..1: how much room this model's keys have (1 all free, 0 all cooling
     *  or at their limit). */
    headroom: number;
}

/** The parts a score is made of, each 0..1. */
export interface ScoreParts {
    reliability: number;
    speed: number;
    capability: number;
    cost: number;
    headroom: number;
}

export type Weights = ScoreParts;

/** The weight of each part per strategy. Each row sums to 1. */
export const STRATEGY_WEIGHTS: Readonly<Record<Exclude<RouteStrategy, "custom">, Weights>> = {
    balanced: { reliability: 0.35, speed: 0.2, capability: 0.25, cost: 0.1, headroom: 0.1 },
    smart: { reliability: 0.2, speed: 0.05, capability: 0.6, cost: 0, headroom: 0.15 },
    fast: { reliability: 0.2, speed: 0.6, capability: 0.1, cost: 0, headroom: 0.1 },
    reliable: { reliability: 0.65, speed: 0.1, capability: 0.1, cost: 0, headroom: 0.15 },
    cheap: { reliability: 0.2, speed: 0.1, capability: 0.1, cost: 0.5, headroom: 0.1 }
};

/** What kind of work a call is, from `X-Polar-Task-Type`. */
export const TASK_TYPES = ["code", "chat", "auto"] as const;
export type TaskType = (typeof TASK_TYPES)[number];

/** The task type a header value names; anything else is `auto`. Pure. */
export function taskTypeOf(value: string | null | undefined): TaskType {
    const text = value?.trim().toLowerCase();
    return text === "code" || text === "chat" ? text : "auto";
}

/**
 * The weights after a task type's bias: code moves `share` of the speed weight
 * onto capability (a coding call wants the model that gets it right), chat
 * moves `share` of capability onto speed (a conversation wants an answer now).
 * Pure.
 */
export function biasedWeights(weights: Weights, task: TaskType, share: number): Weights {
    const part = Math.min(1, Math.max(0, share));
    if (task === "code") {
        const moved = weights.speed * part;
        return { ...weights, speed: weights.speed - moved, capability: weights.capability + moved };
    }
    if (task === "chat") {
        const moved = weights.capability * part;
        return { ...weights, capability: weights.capability - moved, speed: weights.speed + moved };
    }
    return weights;
}

/** Observations below this count are no evidence at all. */
export const EVIDENCE_FLOOR = 5;
/** Observations at which live parts count for half. */
export const EVIDENCE_HALF = 20;

/** How much the live parts of a model count, 0..1, from how often it was
 *  seen. Pure. */
export function confidence(stats: Pick<ModelStats, "successes" | "failures">): number {
    const seen = stats.successes + stats.failures;
    if (seen < EVIDENCE_FLOOR) return 0;
    return seen / (seen + EVIDENCE_HALF);
}

/** A seeded random source in [0, 1) (mulberry32), for tests and for one
 *  ranking that must be repeatable. Pure. */
export function seededRandom(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** A standard normal sample (Box-Muller). */
function normal(random: () => number): number {
    const u = Math.max(random(), Number.MIN_VALUE);
    const v = random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** A Gamma(shape, 1) sample (Marsaglia and Tsang; shape < 1 boosted). */
function gamma(shape: number, random: () => number): number {
    if (shape < 1) return gamma(shape + 1, random) * Math.pow(Math.max(random(), Number.MIN_VALUE), 1 / shape);
    const d = shape - 1 / 3;
    const c = 1 / Math.sqrt(9 * d);
    for (;;) {
        let x: number;
        let v: number;
        do {
            x = normal(random);
            v = 1 + c * x;
        } while (v <= 0);
        v = v * v * v;
        const u = random();
        if (u < 1 - 0.0331 * x ** 4) return d * v;
        if (Math.log(Math.max(u, Number.MIN_VALUE)) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
    }
}

/** A sample from Beta(alpha, beta). Pure apart from `random`. */
export function betaSample(alpha: number, beta: number, random: () => number): number {
    const x = gamma(alpha, random);
    const y = gamma(beta, random);
    return x + y === 0 ? 0.5 : x / (x + y);
}

/** The posterior mean of a model's reliability under a uniform prior. Pure. */
export function reliabilityMean(stats: Pick<ModelStats, "successes" | "failures">): number {
    return (stats.successes + 1) / (stats.successes + stats.failures + 2);
}

/** Speed from timings: a quick first token counts most. 1 is instant,
 *  0.5 two seconds to the first token; unknown is 0.5. Pure. */
export function speedOf(stats: Pick<ModelStats, "latencyMs" | "ttftMs">): number {
    const first = stats.ttftMs ?? (stats.latencyMs !== null ? stats.latencyMs / 3 : null);
    if (first === null) return 0.5;
    const quick = 1 / (1 + first / 2_000);
    if (stats.latencyMs === null) return quick;
    const whole = 1 / (1 + stats.latencyMs / 20_000);
    return 0.75 * quick + 0.25 * whole;
}

/** What a model can do: its window (log scale up to a million tokens), and
 *  whether it reasons, calls tools and reads images. Pure. */
export function capabilityOf(candidate: Pick<Candidate, "contextTokens" | "reasoning" | "tools" | "vision">): number {
    const window =
        candidate.contextTokens > 0
            ? Math.min(1, Math.log10(Math.max(candidate.contextTokens, 1_000) / 1_000) / 3)
            : 0.4;
    return 0.4 * window + 0.35 * (candidate.reasoning ? 1 : 0) + 0.15 * (candidate.tools ? 1 : 0) + 0.1 * (candidate.vision ? 1 : 0);
}

/** Cheapness: free is 1, a few dollars per million tokens about 0.5, an
 *  unknown price 0.5. Pure. */
export function cheapnessOf(candidate: Pick<Candidate, "free" | "costInput" | "costOutput">): number {
    if (candidate.free) return 1;
    if (candidate.costInput === null && candidate.costOutput === null) return 0.5;
    const blended = (candidate.costInput ?? 0) * 0.75 + (candidate.costOutput ?? candidate.costInput ?? 0) * 0.25;
    return 1 / (1 + blended / 3);
}

/** How a ranking is asked for. */
export interface RankRequest {
    strategy: RouteStrategy;
    task: TaskType;
    taskShare: number;
    /** Where the candidates come from: Automatic's rules or the person's list. */
    pool: "automatic" | "chain";
    random: () => number;
}

/** One candidate's score, as the ranking and the routing screen read it. */
export interface Scored<T> {
    item: T;
    score: number;
    parts: ScoreParts;
    confidence: number;
}

/** Weight of a candidate's place in the order it came in, against a part:
 *  enough to break ties the way the list reads, never enough to keep a model
 *  that keeps failing in front. */
const PRIOR_WEIGHT: Readonly<Record<RouteStrategy, number>> = {
    custom: 1,
    balanced: 0.1,
    smart: 0.05,
    fast: 0.05,
    reliable: 0.05,
    cheap: 0.05
};
/** The same over Automatic's candidates with `balanced`, where the place is
 *  the rules' verdict for this turn and only evidence should move it. */
const RULES_PRIOR_WEIGHT = 0.2;
/** What a model whose keys are all cooling or spent loses. */
const NO_HEADROOM_PENALTY = 0.3;

/**
 * The score of each candidate, in the order given. `sample` draws
 * reliability from the posterior (a call ranking); without it the mean is
 * used (the screen showing the scores, which must not flicker). Pure apart
 * from `random`.
 */
export function scoreCandidates<T>(
    items: readonly T[],
    describe: (item: T) => { candidate: Candidate; stats: ModelStats },
    request: RankRequest,
    sample = true
): Scored<T>[] {
    const count = items.length;
    const strategy = request.strategy === "custom" ? "balanced" : request.strategy;
    const weights = biasedWeights(STRATEGY_WEIGHTS[strategy], request.task, request.taskShare);
    // Over Automatic's candidates, balanced keeps what the rules decided about
    // capability and price and lets only what was seen move a model.
    const liveOnly = request.pool === "automatic" && request.strategy === "balanced";
    return items.map((item, index) => {
        const { candidate, stats } = describe(item);
        const sure = confidence(stats);
        const drawn = sample && sure > 0 ? betaSample(stats.successes + 1, stats.failures + 1, request.random) : reliabilityMean(stats);
        const parts: ScoreParts = {
            reliability: sure * drawn + (1 - sure) * 0.5,
            speed: sure * speedOf(stats) + (1 - sure) * 0.5,
            capability: capabilityOf(candidate),
            cost: cheapnessOf(candidate),
            headroom: Math.min(1, Math.max(0, candidate.headroom))
        };
        const prior = count <= 1 ? 1 : 1 - index / (count - 1);
        let score: number;
        if (request.strategy === "custom") {
            score = prior;
        } else if (liveOnly) {
            // Centered so a model with no evidence keeps exactly its place.
            const live =
                weights.reliability * (parts.reliability - 0.5) + weights.speed * (parts.speed - 0.5);
            score = RULES_PRIOR_WEIGHT * prior + live;
        } else {
            score =
                PRIOR_WEIGHT[request.strategy] * prior +
                weights.reliability * parts.reliability +
                weights.speed * parts.speed +
                weights.capability * parts.capability +
                weights.cost * parts.cost +
                weights.headroom * parts.headroom -
                NO_HEADROOM_PENALTY * (1 - parts.headroom);
        }
        return { item, score, parts, confidence: sure };
    });
}

/** `items` best first for the request; equal scores keep their order. Pure
 *  apart from `random`. */
export function rankCandidates<T>(
    items: readonly T[],
    describe: (item: T) => { candidate: Candidate; stats: ModelStats },
    request: RankRequest
): T[] {
    if (request.strategy === "custom" || items.length <= 1) return [...items];
    return scoreCandidates(items, describe, request)
        .map((entry, index) => ({ ...entry, index }))
        .sort((a, b) => b.score - a.score || a.index - b.index)
        .map((entry) => entry.item);
}

/** A model's score under a strategy from its parts alone - no place in a
 *  list, no sampling - as the routing screen shows it. 0..1. Pure. */
export function strategyScore(parts: ScoreParts, strategy: RouteStrategy, task: TaskType = "auto", share = 0): number {
    const weights = biasedWeights(STRATEGY_WEIGHTS[strategy === "custom" ? "balanced" : strategy], task, share);
    return (
        weights.reliability * parts.reliability +
        weights.speed * parts.speed +
        weights.capability * parts.capability +
        weights.cost * parts.cost +
        weights.headroom * parts.headroom
    );
}

/** A model's parts as the screen shows them: the posterior mean, never a
 *  sample. Pure. */
export function displayParts(candidate: Candidate, stats: ModelStats): ScoreParts {
    const sure = confidence(stats);
    return {
        reliability: sure * reliabilityMean(stats) + (1 - sure) * 0.5,
        speed: sure * speedOf(stats) + (1 - sure) * 0.5,
        capability: capabilityOf(candidate),
        cost: cheapnessOf(candidate),
        headroom: Math.min(1, Math.max(0, candidate.headroom))
    };
}
