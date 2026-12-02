/**
 * What the router records of every step: per person, each refused step and
 * the one that answered, buffered and written in batches with the buffer
 * bounded; per model, deployment-wide, successes and the failures that are the
 * model's, with median timings, flushed as hourly increments and read back
 * after a restart. And the router reporting each step's outcome, timed.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    created: [] as unknown[][],
    createFails: false,
    upserts: [] as unknown[],
    upsertFails: false,
    groupByArgs: [] as unknown[],
    groupRows: [] as unknown[],
    statRows: [] as unknown[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        polarRouteOutcome: {
            createMany: vi.fn(async ({ data }: { data: unknown[] }) => {
                if (db.createFails) throw new Error("db down");
                db.created.push(data);
                return { count: data.length };
            }),
            deleteMany: vi.fn(async () => ({ count: 0 })),
            groupBy: vi.fn(async (args: unknown) => {
                db.groupByArgs.push(args);
                return db.groupRows;
            })
        },
        polarRouteStat: {
            upsert: vi.fn((args: unknown) => args),
            deleteMany: vi.fn(async () => ({ count: 0 })),
            groupBy: vi.fn(async () => db.statRows)
        },
        $transaction: vi.fn(async (list: unknown[]) => {
            if (db.upsertFails) throw new Error("db down");
            db.upserts.push(...list);
            return list;
        }),
        userModelKey: { updateMany: vi.fn(async () => ({ count: 1 })) }
    }
}));

const outcomes = await import("@/lib/polar/router/outcomes");
const stats = await import("@/lib/polar/router/stats");
const { routeMiddleware } = await import("@/lib/polar/router/chain");
const { resetRouteHealth } = await import("@/lib/polar/router/health");
const { resetKeyAdmission } = await import("@/lib/polar/router/limits");

const USER = "0190a3c2-7a3e-7000-8000-0000000000aa";
const KEY = "0190a3c2-7a3e-7000-8000-000000000001";

beforeEach(() => {
    outcomes.resetRouteOutcomes();
    stats.resetRouteStats();
    resetRouteHealth();
    resetKeyAdmission();
    db.created = [];
    db.createFails = false;
    db.upserts = [];
    db.upsertFails = false;
    db.groupByArgs = [];
    db.groupRows = [];
    db.statRows = [];
});

const outcome = (patch: Partial<Parameters<typeof outcomes.noteRouteOutcome>[0]> = {}) => ({
    userId: USER,
    provider: "groq",
    model: "llama",
    keyId: KEY,
    kind: "ok" as const,
    latencyMs: 812.4,
    surface: "api",
    ...patch
});

describe("route outcomes", () => {
    it("buffers each step and writes them in one batch", async () => {
        outcomes.noteRouteOutcome(outcome());
        outcomes.noteRouteOutcome(outcome({ kind: "rate", keyId: "not-a-uuid", latencyMs: null }));
        expect(outcomes.bufferedOutcomes()).toHaveLength(2);
        await outcomes.flushRouteOutcomes();
        expect(db.created).toHaveLength(1);
        expect(db.created[0]).toEqual([
            expect.objectContaining({ userId: USER, provider: "groq", kind: "ok", keyId: KEY, latencyMs: 812, surface: "api" }),
            expect.objectContaining({ kind: "rate", keyId: null, latencyMs: null })
        ]);
        expect(outcomes.bufferedOutcomes()).toHaveLength(0);
    });

    it("never buffers a step without a person, and never grows past its bound", () => {
        outcomes.noteRouteOutcome(outcome({ userId: "anyone" }));
        expect(outcomes.bufferedOutcomes()).toHaveLength(0);
        for (let index = 0; index < outcomes.OUTCOME_BUFFER_MOST + 50; index++) {
            outcomes.noteRouteOutcome(outcome({ model: `m-${index}` }));
        }
        expect(outcomes.bufferedOutcomes()).toHaveLength(outcomes.OUTCOME_BUFFER_MOST);
        // The oldest went first.
        expect(outcomes.bufferedOutcomes()[0]!.model).not.toBe("m-0");
    });

    it("drops a batch the database refuses instead of retrying it for ever", async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const warns = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        db.createFails = true;
        outcomes.noteRouteOutcome(outcome());
        await outcomes.flushRouteOutcomes();
        expect(outcomes.bufferedOutcomes()).toHaveLength(0);
        expect(errors).toHaveBeenCalled();
        errors.mockRestore();
        warns.mockRestore();
    });

    it("reads one person's steps, bounded, and folds them per model", async () => {
        db.groupRows = [
            { provider: "groq", model: "llama", kind: "ok", _count: { _all: 3 }, _avg: { latencyMs: 100 } },
            { provider: "groq", model: "llama", kind: "rate", _count: { _all: 1 }, _avg: { latencyMs: 500 } },
            { provider: "anthropic", model: "claude-a", kind: "ok", _count: { _all: 1 }, _avg: { latencyMs: null } }
        ];
        const since = new Date("2026-11-01T00:00:00Z");
        const rows = await outcomes.routeOutcomes({ scope: { userId: USER }, since, take: 99_999 });
        const args = db.groupByArgs[0] as { where: Record<string, unknown>; take: number };
        expect(args.where).toMatchObject({ userId: USER, createdAt: { gte: since } });
        expect(args.take).toBe(outcomes.OUTCOMES_READ_MOST);
        expect(rows[0]).toEqual({
            provider: "groq",
            model: "llama",
            attempts: 4,
            successes: 3,
            failures: 1,
            byKind: { rate: 1 },
            successRate: 0.75,
            avgLatencyMs: 200
        });
        expect(rows[1]).toMatchObject({ provider: "anthropic", successRate: 1, avgLatencyMs: null });
        // The deployment scope names no person, on purpose.
        await outcomes.routeOutcomes({ scope: { deployment: true }, since });
        expect((db.groupByArgs[1] as { where: Record<string, unknown> }).where).not.toHaveProperty("userId");
    });
});

describe("route stats", () => {
    it("counts answers and the model's own failures, not the key's", () => {
        stats.noteStepStats({ provider: "groq", model: "llama", kind: "ok", latencyMs: 1_000, ttftMs: 100 });
        stats.noteStepStats({ provider: "groq", model: "llama", kind: "ok", latencyMs: 3_000, ttftMs: 300 });
        stats.noteStepStats({ provider: "groq", model: "llama", kind: "busy", latencyMs: 50, ttftMs: null });
        stats.noteStepStats({ provider: "groq", model: "llama", kind: "key", latencyMs: 50, ttftMs: null });
        stats.noteStepStats({ provider: "groq", model: "llama", kind: "credit", latencyMs: 50, ttftMs: null });
        expect(stats.statsOf("groq", "llama")).toEqual({ successes: 2, failures: 1, latencyMs: 2_000, ttftMs: 200 });
        expect(stats.countsAgainstModel("key")).toBe(false);
        expect(stats.countsAgainstModel("down")).toBe(true);
        expect(stats.median([5, 1, 3])).toBe(3);
        expect(stats.median([])).toBeNull();
    });

    it("keeps at most STATS_MOST models in memory", () => {
        for (let index = 0; index < stats.STATS_MOST + 25; index++) {
            stats.noteStepStats({ provider: "p", model: `m-${index}`, kind: "ok", latencyMs: 1, ttftMs: 1 });
        }
        expect(stats.routeStatsSize()).toBe(stats.STATS_MOST);
    });

    it("flushes hourly increments, and puts the counts back when the write fails", async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const now = Date.UTC(2026, 10, 30, 10, 15);
        stats.noteStepStats({ provider: "groq", model: "llama", kind: "ok", latencyMs: 400, ttftMs: 40 }, now);
        db.upsertFails = true;
        await stats.flushRouteStats(now);
        expect(db.upserts).toHaveLength(0);
        db.upsertFails = false;
        await stats.flushRouteStats(now);
        expect(db.upserts).toHaveLength(1);
        const upsert = db.upserts[0] as { where: { provider_model_hour: { hour: Date } }; update: Record<string, unknown> };
        expect(upsert.where.provider_model_hour.hour.toISOString()).toBe("2026-11-30T10:00:00.000Z");
        expect(upsert.update).toMatchObject({ successes: { increment: 1 }, latencyMsSum: { increment: 400 } });
        // Nothing left to write.
        await stats.flushRouteStats(now);
        expect(db.upserts).toHaveLength(1);
        errors.mockRestore();
    });

    it("keeps an hour's counts that ended before they were written", async () => {
        const ten = Date.UTC(2026, 10, 30, 10, 59);
        stats.noteStepStats({ provider: "groq", model: "llama", kind: "ok", latencyMs: 1, ttftMs: 1 }, ten);
        stats.noteStepStats({ provider: "groq", model: "llama", kind: "ok", latencyMs: 1, ttftMs: 1 }, ten + 2 * 60_000);
        await stats.flushRouteStats(ten + 2 * 60_000);
        const hours = (db.upserts as Array<{ where: { provider_model_hour: { hour: Date } } }>).map((entry) =>
            entry.where.provider_model_hour.hour.toISOString()
        );
        expect(hours.sort()).toEqual(["2026-11-30T10:00:00.000Z", "2026-11-30T11:00:00.000Z"]);
    });

    it("reads the last week back once, after a restart", async () => {
        db.statRows = [
            {
                provider: "groq",
                model: "llama",
                _sum: { successes: 40, failures: 2, latencyMsSum: 8_000, latencyCount: 4, ttftMsSum: 400, ttftCount: 4 }
            }
        ];
        await stats.hydrateRouteStats();
        await stats.hydrateRouteStats();
        expect(stats.statsOf("groq", "llama")).toEqual({ successes: 40, failures: 2, latencyMs: 2_000, ttftMs: 100 });
    });
});

describe("the router reports each step", () => {
    const fake = (modelId: string, answer: () => Promise<unknown>) => ({
        specificationVersion: "v4",
        provider: "test.chat",
        modelId,
        supportedUrls: {},
        doGenerate: vi.fn(answer),
        doStream: vi.fn(answer)
    });
    const step = (model: ReturnType<typeof fake>, provider: string) => ({
        model: () => model as never,
        modelId: model.modelId,
        provider,
        free: false,
        reasoning: false,
        routeReasoning: "inherit" as const,
        keyId: undefined
    });
    const busy = Object.assign(new Error("busy"), {
        statusCode: 529,
        responseBody: JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } })
    });

    it("times the refused step and the one that answered", async () => {
        const seen: Array<{ index: number; kind: string; latencyMs: number | null }> = [];
        const first = fake("a", () => Promise.reject(busy));
        const second = fake("b", async () => ({ content: [{ type: "text", text: "hi" }] }));
        const middleware = routeMiddleware([step(first, "anthropic"), step(second, "groq")], {
            sleep: async () => undefined,
            onOutcome: (index, timing) => seen.push({ index, kind: timing.kind, latencyMs: timing.latencyMs })
        });
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await middleware.wrapGenerate!({ doGenerate: vi.fn(), doStream: vi.fn(), params: { prompt: [] } as never, model: {} as never });
        expect(seen.map((entry) => [entry.index, entry.kind])).toEqual([
            [0, "busy"],
            [1, "ok"]
        ]);
        for (const entry of seen) expect(entry.latencyMs).toBeGreaterThanOrEqual(0);
    });

    it("tells only a model taking over that it is doing so", async () => {
        const prompts: unknown[] = [];
        const answer = (id: string) =>
            fake(id, async () => ({ content: [{ type: "text", text: "ok" }] }));
        const same = answer("llama");
        same.doGenerate.mockImplementation(async (params: { prompt: unknown }) => {
            prompts.push(params.prompt);
            return { content: [{ type: "text", text: "ok" }] };
        });
        const prompt = [
            { role: "user", content: [{ type: "text", text: "hi" }] },
            { role: "assistant", content: [{ type: "text", text: "hello" }] },
            { role: "user", content: [{ type: "text", text: "and?" }] }
        ];
        const run = (from: { provider: string; model: string }) =>
            routeMiddleware([step(same, "groq")], {
                handoff: () => from,
                handoffNote: (previous) => `NOTE ${previous.model}`
            }).wrapGenerate!({ doGenerate: vi.fn(), doStream: vi.fn(), params: { prompt } as never, model: {} as never });
        await run({ provider: "groq", model: "llama" });
        await run({ provider: "anthropic", model: "claude-a" });
        expect((prompts[0] as unknown[]).length).toBe(3);
        expect(prompts[1]).toEqual([{ role: "system", content: "NOTE claude-a" }, ...prompt]);
    });
});
