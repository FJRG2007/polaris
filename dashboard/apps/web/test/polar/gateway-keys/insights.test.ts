/**
 * The gateway's breakdowns of a usage period: success read from the
 * refusals answered elsewhere, per provider and per key, cache hits and mean
 * answer time; every read bounded and on the person's own rows, another
 * person's key never named; the deployment's report across every account;
 * the 24-hour window in hours.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    groups: [] as Array<Record<string, any>>,
    counts: [] as Array<Record<string, any>>,
    aggregates: [] as Array<Record<string, any>>,
    raw: [] as Array<{ strings: TemplateStringsArray; values: unknown[] }>,
    keyReads: [] as Array<Record<string, any>>,
    /** The router's grouped step record; null makes the read fail. */
    outcomes: [] as Array<Record<string, any>> | null,
    outcomeReads: [] as Array<Record<string, any>>
}));

vi.mock("@polaris/db", () => ({
    Prisma: { sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }) },
    prisma: {
        $queryRaw: async (query: { strings: TemplateStringsArray; values: unknown[] }) => {
            state.raw.push(query);
            return [
                {
                    day: new Date("2026-11-30T09:00:00Z"),
                    answers: 4n,
                    input: 40n,
                    output: 10n,
                    cost: 0.1
                }
            ];
        },
        polarUsage: {
            groupBy: async (args: Record<string, any>) => {
                state.groups.push(args);
                const by = args.by.join(",");
                if (by === "provider")
                    return [
                        {
                            provider: "groq",
                            _count: { _all: 8 },
                            _sum: {
                                inputTokens: 80,
                                outputTokens: 20,
                                cachedTokens: 5,
                                costUsd: 0
                            },
                            _avg: { answerMs: 1200.4 }
                        }
                    ];
                if (by === "keyId,provider")
                    return [
                        {
                            keyId: "mine",
                            provider: "groq",
                            _count: { _all: 5 },
                            _sum: {
                                inputTokens: 50,
                                outputTokens: 10,
                                cachedTokens: 0,
                                costUsd: 0
                            },
                            _avg: { answerMs: 900 }
                        },
                        {
                            keyId: "shared",
                            provider: "groq",
                            _count: { _all: 2 },
                            _sum: { inputTokens: 20, outputTokens: 5, cachedTokens: 0, costUsd: 0 },
                            _avg: { answerMs: null }
                        },
                        {
                            keyId: "theirs",
                            provider: "groq",
                            _count: { _all: 1 },
                            _sum: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, costUsd: 0 },
                            _avg: { answerMs: null }
                        },
                        {
                            keyId: "team",
                            provider: "groq",
                            _count: { _all: 1 },
                            _sum: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, costUsd: 0 },
                            _avg: { answerMs: null }
                        }
                    ];
                if (by === "fellBackFrom")
                    return [
                        { fellBackFrom: "groq/llama", _count: { _all: 2 } },
                        { fellBackFrom: "cerebras/glm", _count: { _all: 3 } }
                    ];
                if (by === "userId")
                    return [
                        {
                            userId: "u9",
                            _count: { _all: 8 },
                            _sum: { inputTokens: 80, outputTokens: 20, costUsd: 0.2 }
                        }
                    ];
                return [];
            },
            count: async (args: Record<string, any>) => {
                state.counts.push(args);
                return args.where.cached ? 3 : 1;
            },
            aggregate: async (args: Record<string, any>) => {
                state.aggregates.push(args);
                return {
                    _count: { _all: 8 },
                    _avg: { answerMs: 1000.6 },
                    _sum: { inputTokens: 80, outputTokens: 20, cachedTokens: 5, costUsd: 0.2 }
                };
            }
        },
        userModelKey: {
            findMany: async (args: Record<string, any>) => {
                state.keyReads.push(args);
                return [
                    { id: "mine", name: "work", userId: "u1", orgId: null },
                    { id: "shared", name: "deploy-key", userId: null, orgId: null },
                    { id: "theirs", name: "secret-name", userId: "u2", orgId: null },
                    { id: "team", name: "org-key", userId: null, orgId: "o1" }
                ];
            }
        },
        user: { findMany: async () => [{ id: "u9", name: "Ada" }] },
        polarRouteOutcome: {
            groupBy: async (args: Record<string, any>) => {
                state.outcomeReads.push(args);
                if (state.outcomes === null) throw new Error("relation does not exist");
                return state.outcomes;
            }
        }
    }
}));

const insights = await import("@/lib/polar/usage-insights");
const report = await import("@/lib/polar/usage-report");

const NOW = new Date("2026-11-30T10:30:00Z");

beforeEach(() => {
    state.groups = [];
    state.counts = [];
    state.aggregates = [];
    state.raw = [];
    state.keyReads = [];
    state.outcomes = [];
    state.outcomeReads = [];
});

describe("the pure parts", () => {
    it("rates success as answers over answers plus refusals", () => {
        expect(insights.rate(8, 2)).toBe(0.8);
        expect(insights.rate(0, 0)).toBeNull();
        expect(insights.rate(0, 3)).toBe(0);
    });

    it("counts refusals by the provider they left", () => {
        const found = insights.failuresByProvider([
            { from: "groq/a", count: 2 },
            { from: "groq/b/c", count: 1 },
            { from: null, count: 9 },
            { from: "/x", count: 4 }
        ]);
        expect([...found]).toEqual([["groq", 3]]);
    });

    it("lists a provider that only refused, at a rate of nothing", () => {
        const slices = insights.providerSlices([], new Map([["cerebras", 2]]));
        expect(slices).toEqual([
            expect.objectContaining({
                provider: "cerebras",
                answers: 0,
                failures: 2,
                successRate: 0
            })
        ]);
    });
});

describe("one person's breakdowns", () => {
    it("reads only their rows, bounded, and names only their own and the deployment's keys", async () => {
        const found = await insights.usageInsights("u1", "7d", NOW);
        for (const query of [...state.groups, ...state.counts, ...state.aggregates]) {
            expect(query.where.userId).toBe("u1");
            expect(query.where.createdAt.gte.toISOString()).toBe("2026-11-24T00:00:00.000Z");
        }
        for (const query of state.groups) expect(query.take).toBeGreaterThan(0);
        expect(state.groups.some((query) => query.by[0] === "userId")).toBe(false);
        expect(found).toMatchObject({ attempts: 13, failures: 5, cacheHits: 3, avgAnswerMs: 1001 });
        expect(found.successRate).toBeCloseTo(8 / 13);
        expect(found.providers.map((row) => [row.provider, row.failures, row.successRate])).toEqual(
            [
                ["groq", 2, 0.8],
                ["cerebras", 3, 0]
            ]
        );
        expect(found.keys.map((row) => [row.keyId, row.name, row.owner])).toEqual([
            ["mine", "work", "own"],
            ["shared", "deploy-key", "instance"],
            ["theirs", null, "other"],
            ["team", null, "other"]
        ]);
        expect(state.keyReads[0]!.take).toBe(4);
        expect(found.people).toBeUndefined();
    });
});

describe("failures from the router's record of every step", () => {
    const step = (provider: string, kind: string, count: number) => ({
        provider,
        model: "m",
        kind,
        _count: { _all: count },
        _avg: { latencyMs: 100 }
    });

    it("counts each refused step against the provider that refused, a call that failed everywhere included", async () => {
        state.outcomes = [
            step("groq", "ok", 8),
            step("groq", "rate", 1),
            step("mistral", "down", 4)
        ];
        const found = await insights.usageInsights("u1", "7d", NOW);
        expect(found).toMatchObject({ attempts: 13, failures: 5 });
        expect(found.providers.map((row) => [row.provider, row.failures])).toEqual([
            ["groq", 1],
            ["mistral", 4]
        ]);
    });

    it("reads only the person's own steps, from the window's start, bounded", async () => {
        await insights.usageInsights("u1", "7d", NOW);
        expect(state.outcomeReads).toHaveLength(1);
        expect(state.outcomeReads[0]!.where.userId).toBe("u1");
        expect(state.outcomeReads[0]!.where.createdAt.gte.toISOString()).toBe(
            "2026-11-24T00:00:00.000Z"
        );
        expect(state.outcomeReads[0]!.take).toBeGreaterThan(0);
    });

    it("reads every account's steps for the deployment's report", async () => {
        const found = await insights.usageInsights(null, "7d", NOW);
        expect(state.outcomeReads[0]!.where.userId).toBeUndefined();
        expect(found.keys.find((row) => row.keyId === "team")).toMatchObject({
            owner: "other",
            name: null
        });
    });

    it("falls back to the answers that stood in when the record cannot be read", async () => {
        state.outcomes = null;
        const found = await insights.usageInsights("u1", "7d", NOW);
        expect(found.failures).toBe(5);
    });

    it("folds steps per provider and skips the ones that answered", () => {
        const found = insights.outcomeFailuresByProvider([
            { provider: "groq", failures: 2 },
            { provider: "groq", failures: 1 },
            { provider: "cerebras", failures: 0 }
        ]);
        expect([...found]).toEqual([["groq", 3]]);
    });
});

describe("the deployment's report", () => {
    it("reads every account, names who spent most, and never another person's key", async () => {
        const found = await report.polarUsageReport("u1", "24h", NOW);
        expect(found.bucket).toBe("hour");
        expect(found.days).toHaveLength(24);
        state.raw = [];
        state.groups = [];
        const all = await insights.deploymentUsageReport("24h", NOW);
        expect(all.bucket).toBe("hour");
        expect(all.days).toHaveLength(24);
        expect(new Date(all.from).toISOString()).toBe("2026-11-29T11:00:00.000Z");
        expect(all.days.find((bucket) => bucket.answers > 0)?.t).toBe(
            Date.parse("2026-11-30T09:00:00Z")
        );
        expect(state.raw[0]!.strings.join("?")).toContain("date_trunc('hour'");
        expect(state.raw[0]!.strings.join("?")).not.toContain("userId");
        for (const query of state.groups) expect(query.where.userId).toBeUndefined();
        expect(all.totals).toMatchObject({
            answers: 8,
            inputTokens: 80,
            outputTokens: 20,
            unpriced: 1
        });
        expect(all.insights?.people).toEqual([
            { userId: "u9", name: "Ada", answers: 8, tokens: 100, costUsd: 0.2 }
        ]);
        expect(all.insights?.keys.map((row) => row.name)).toEqual([null, "deploy-key", null, null]);
        expect(all.chats).toEqual([]);
    });

    it("spans the last twenty-four whole hours for the day's window", () => {
        const { from, to } = report.windowDays("24h", NOW);
        expect(new Date(to).toISOString()).toBe("2026-11-30T10:00:00.000Z");
        expect((to - from) / 3_600_000).toBe(23);
        expect(report.bucketMs("24h")).toBe(3_600_000);
        expect(report.bucketMs("7d")).toBe(86_400_000);
    });
});
