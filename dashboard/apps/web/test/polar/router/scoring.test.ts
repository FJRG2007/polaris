/**
 * The bandit and the strategies: a seeded random source repeats, the Beta
 * sample stays in range and centers on the posterior mean, live parts count
 * only with evidence, a task type moves weight without changing the total,
 * and each strategy prefers what it says - while `custom`, and `balanced`
 * over Automatic's candidates with no evidence, keep the order given.
 */

import { describe, expect, it } from "vitest";
import {
    EVIDENCE_FLOOR,
    STRATEGY_WEIGHTS,
    betaSample,
    biasedWeights,
    confidence,
    rankCandidates,
    reliabilityMean,
    seededRandom,
    speedOf,
    strategyScore,
    displayParts,
    taskTypeOf,
    NO_STATS,
    type Candidate,
    type ModelStats,
    type RankRequest
} from "@/lib/polar/router/scoring";

const base: Candidate = {
    provider: "p",
    model: "m",
    contextTokens: 128_000,
    reasoning: false,
    tools: true,
    vision: false,
    costInput: 1,
    costOutput: 2,
    free: false,
    headroom: 1
};

type Item = { id: string; candidate: Candidate; stats: ModelStats };
const item = (id: string, candidate: Partial<Candidate> = {}, stats: Partial<ModelStats> = {}): Item => ({
    id,
    candidate: { ...base, model: id, ...candidate },
    stats: { ...NO_STATS, ...stats }
});
const describeItem = (entry: Item) => ({ candidate: entry.candidate, stats: entry.stats });
const ask = (patch: Partial<RankRequest>): RankRequest => ({
    strategy: "balanced",
    task: "auto",
    taskShare: 0.3,
    pool: "chain",
    random: seededRandom(42),
    ...patch
});
const ids = (items: Item[]) => items.map((entry) => entry.id);

describe("the random source and the Beta posterior", () => {
    it("repeats for the same seed and differs for another", () => {
        const a = seededRandom(7);
        const b = seededRandom(7);
        const c = seededRandom(8);
        const first = [a(), a(), a()];
        expect([b(), b(), b()]).toEqual(first);
        expect([c(), c(), c()]).not.toEqual(first);
        for (const value of first) expect(value).toBeGreaterThanOrEqual(0);
        for (const value of first) expect(value).toBeLessThan(1);
    });

    it("samples within [0, 1], centered on the posterior mean", () => {
        const random = seededRandom(1);
        const samples = Array.from({ length: 4_000 }, () => betaSample(81, 21, random));
        for (const sample of samples) {
            expect(sample).toBeGreaterThanOrEqual(0);
            expect(sample).toBeLessThanOrEqual(1);
        }
        const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
        expect(mean).toBeCloseTo(81 / 102, 1);
        // Shapes under one still sample.
        expect(betaSample(0.5, 0.5, random)).toBeGreaterThanOrEqual(0);
    });

    it("reads reliability as the mean under a uniform prior", () => {
        expect(reliabilityMean({ successes: 0, failures: 0 })).toBe(0.5);
        expect(reliabilityMean({ successes: 8, failures: 0 })).toBeCloseTo(0.9);
    });
});

describe("evidence and weights", () => {
    it("counts nothing below the floor, and more with more evidence", () => {
        expect(confidence({ successes: EVIDENCE_FLOOR - 1, failures: 0 })).toBe(0);
        const some = confidence({ successes: 10, failures: 0 });
        const more = confidence({ successes: 200, failures: 0 });
        expect(some).toBeGreaterThan(0);
        expect(more).toBeGreaterThan(some);
        expect(more).toBeLessThan(1);
    });

    it("moves a share of speed onto capability for code, and back for chat", () => {
        const weights = STRATEGY_WEIGHTS.balanced;
        const code = biasedWeights(weights, "code", 0.3);
        expect(code.speed).toBeCloseTo(weights.speed * 0.7);
        expect(code.capability).toBeCloseTo(weights.capability + weights.speed * 0.3);
        const chat = biasedWeights(weights, "chat", 0.3);
        expect(chat.capability).toBeCloseTo(weights.capability * 0.7);
        expect(chat.speed).toBeCloseTo(weights.speed + weights.capability * 0.3);
        expect(biasedWeights(weights, "auto", 0.3)).toEqual(weights);
        const sum = (w: typeof weights) => w.reliability + w.speed + w.capability + w.cost + w.headroom;
        expect(sum(code)).toBeCloseTo(1);
        expect(sum(chat)).toBeCloseTo(1);
        // A share outside 0..1 is held to it.
        expect(biasedWeights(weights, "code", 5).speed).toBe(0);
    });

    it("reads the task type header, anything else as auto", () => {
        expect(taskTypeOf("CODE")).toBe("code");
        expect(taskTypeOf(" chat ")).toBe("chat");
        expect(taskTypeOf("auto")).toBe("auto");
        expect(taskTypeOf("poetry")).toBe("auto");
        expect(taskTypeOf(null)).toBe("auto");
    });

    it("rates a quick first token as fast and unknown timings as average", () => {
        expect(speedOf({ latencyMs: null, ttftMs: null })).toBe(0.5);
        expect(speedOf({ latencyMs: 2_000, ttftMs: 200 })).toBeGreaterThan(speedOf({ latencyMs: 20_000, ttftMs: 4_000 }));
    });

    it("weighs every row of the strategy table to one", () => {
        for (const weights of Object.values(STRATEGY_WEIGHTS)) {
            expect(weights.reliability + weights.speed + weights.capability + weights.cost + weights.headroom).toBeCloseTo(1);
        }
    });
});

describe("ranking", () => {
    const list = [item("a"), item("b"), item("c"), item("d")];

    it("keeps the written order for custom", () => {
        const reliable = [item("a", {}, { successes: 0, failures: 50 }), item("b", {}, { successes: 90 })];
        expect(ids(rankCandidates(reliable, describeItem, ask({ strategy: "custom" })))).toEqual(["a", "b"]);
    });

    it("keeps Automatic's order for balanced while there is no evidence", () => {
        const varied = [
            item("a", { free: true }),
            item("b", { reasoning: true, contextTokens: 1_000_000 }),
            item("c", { costInput: 50 })
        ];
        expect(ids(rankCandidates(varied, describeItem, ask({ pool: "automatic" })))).toEqual(["a", "b", "c"]);
        expect(ids(rankCandidates(list, describeItem, ask({ pool: "automatic" })))).toEqual(["a", "b", "c", "d"]);
    });

    it("lets evidence move a model that keeps failing behind one that answers", () => {
        const seen = [item("a", {}, { successes: 2, failures: 60 }), item("b", {}, { successes: 120, failures: 1 })];
        expect(ids(rankCandidates(seen, describeItem, ask({ pool: "automatic" })))).toEqual(["b", "a"]);
        expect(ids(rankCandidates(seen, describeItem, ask({ strategy: "reliable" })))).toEqual(["b", "a"]);
    });

    it("prefers the quickest for fast, the cheapest for cheap and the most capable for smart", () => {
        const fast = [
            item("slow", {}, { successes: 50, ttftMs: 6_000, latencyMs: 30_000 }),
            item("quick", {}, { successes: 50, ttftMs: 150, latencyMs: 1_500 })
        ];
        expect(ids(rankCandidates(fast, describeItem, ask({ strategy: "fast" })))[0]).toBe("quick");
        const cheap = [item("pricey", { costInput: 15, costOutput: 75 }), item("free", { free: true })];
        expect(ids(rankCandidates(cheap, describeItem, ask({ strategy: "cheap" })))[0]).toBe("free");
        const smart = [
            item("small", { contextTokens: 8_000, reasoning: false }),
            item("big", { contextTokens: 1_000_000, reasoning: true, vision: true })
        ];
        expect(ids(rankCandidates(smart, describeItem, ask({ strategy: "smart" })))[0]).toBe("big");
    });

    it("drops a model whose keys are all cooling under a strategy that reads headroom", () => {
        const cooling = [item("a", { headroom: 0 }), item("b", { headroom: 1 })];
        expect(ids(rankCandidates(cooling, describeItem, ask({ strategy: "reliable" })))[0]).toBe("b");
    });

    it("is repeatable for the same seed", () => {
        const close = [item("a", {}, { successes: 30, failures: 10 }), item("b", {}, { successes: 31, failures: 10 })];
        const once = ids(rankCandidates(close, describeItem, ask({ random: seededRandom(3) })));
        const again = ids(rankCandidates(close, describeItem, ask({ random: seededRandom(3) })));
        expect(again).toEqual(once);
    });

    it("explores: a close race is not always won by the same model", () => {
        const close = [item("a", {}, { successes: 12, failures: 8 }), item("b", {}, { successes: 13, failures: 8 })];
        const winners = new Set<string>();
        for (let seed = 1; seed <= 60; seed++) {
            winners.add(ids(rankCandidates(close, describeItem, ask({ strategy: "reliable", random: seededRandom(seed) })))[0]!);
        }
        expect(winners).toEqual(new Set(["a", "b"]));
    });

    it("scores the display parts with no sampling and no place", () => {
        const parts = displayParts(base, { successes: 40, failures: 0, latencyMs: 1_000, ttftMs: 100 });
        const first = strategyScore(parts, "fast");
        expect(strategyScore(parts, "fast")).toBe(first);
        expect(first).toBeGreaterThan(0);
        expect(first).toBeLessThanOrEqual(1);
        expect(strategyScore(parts, "custom")).toBe(strategyScore(parts, "balanced"));
    });
});
