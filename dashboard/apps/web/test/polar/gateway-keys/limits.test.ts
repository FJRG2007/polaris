/**
 * A key's own allowance with the two limits the gateway added - tokens a
 * minute and requests a month - the Retry-After a fully spent plan answers
 * with, and the bounds on what the router keeps in memory.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    calls: 0,
    today: [] as Array<{ keyId: string; _count: { _all: number }; _sum: Record<string, number> }>,
    month: [] as Array<{ keyId: string; _sum: Record<string, number> }>,
    monthCalls: [] as Array<{ keyId: string; _count: { _all: number } }>
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        polarUsage: {
            groupBy: vi.fn(async (args: { _count?: unknown; _sum?: unknown }) => {
                db.calls += 1;
                if (args._count && args._sum) return db.today;
                if (args._sum) return db.month;
                return db.monthCalls;
            })
        }
    }
}));

const limits = await import("@/lib/polar/router/limits");
const { keyLimitsOf, keyLimitsSchema, NO_KEY_LIMITS, hasKeyLimits, KEY_LIMIT_FIELDS } = await import(
    "@/lib/agents/key-limits"
);
const { quotaRetryAfter, quotaError } = await import("@/lib/polar/router/quota");

beforeEach(() => {
    limits.resetKeyAdmission();
    db.calls = 0;
    db.today = [];
    db.month = [];
    db.monthCalls = [];
});

describe("the two new limits", () => {
    it("are part of the schema, optional, and read from what was stored before them", () => {
        expect(KEY_LIMIT_FIELDS).toContain("tokensPerMinute");
        expect(KEY_LIMIT_FIELDS).toContain("requestsPerMonth");
        expect(NO_KEY_LIMITS.tokensPerMinute).toBeNull();
        // A row written before the fields existed reads as no limit on them.
        const old = keyLimitsOf('{"requestsPerDay":10}');
        expect(old.tokensPerMinute).toBeNull();
        expect(old.requestsPerMonth).toBeNull();
        expect(keyLimitsSchema.safeParse({ tokensPerMinute: 0 }).success).toBe(false);
        expect(keyLimitsSchema.safeParse({ requestsPerMonth: 1.5 }).success).toBe(false);
        expect(hasKeyLimits({ ...NO_KEY_LIMITS, tokensPerMinute: 5 })).toBe(true);
        // An object missing the new fields is not "limited" by them.
        const { tokensPerMinute: _a, requestsPerMonth: _b, ...older } = NO_KEY_LIMITS;
        expect(hasKeyLimits(older as typeof NO_KEY_LIMITS)).toBe(false);
    });
});

describe("tokens a minute", () => {
    const tpm = { ...NO_KEY_LIMITS, tokensPerMinute: 1_000 };

    it("admits calls until the minute's tokens reach the limit, then says when it frees", () => {
        const now = 5_000_000;
        expect(limits.admit("k", tpm, now).ok).toBe(true);
        limits.noteKeyTokens("k", 600, now);
        expect(limits.admit("k", tpm, now + 1).ok).toBe(true);
        limits.noteKeyTokens("k", 400, now + 10_000);
        const refused = limits.admit("k", tpm, now + 20_000);
        expect(refused.ok).toBe(false);
        // The first 600 leave the window a minute after they were spent.
        if (!refused.ok) expect(refused.retryInMs).toBe(40_000);
        expect(limits.admit("k", tpm, now + 60_001).ok).toBe(true);
    });

    it("counts tokens a key spent before its limit was set", () => {
        const now = 7_000_000;
        limits.noteKeyTokens("late", 5_000, now);
        expect(limits.admit("late", tpm, now + 1).ok).toBe(false);
    });

    it("ignores nothing spent and keys with no id", () => {
        limits.noteKeyTokens("zero", 0);
        limits.noteKeyTokens(undefined, 50);
        limits.noteKeyTokens(null, 50);
        expect(limits.trackedKeys().tokens).toBe(0);
        expect(limits.keyPressure("zero").tokensLastMinute).toBe(0);
    });

    it("sums only the last minute", () => {
        const { tokens, kept } = limits.minuteTokens(
            [
                { at: 0, tokens: 10 },
                { at: 30_000, tokens: 20 },
                { at: 59_000, tokens: 30 }
            ],
            61_000
        );
        expect(tokens).toBe(50);
        expect(kept).toHaveLength(2);
    });
});

describe("requests a month", () => {
    it("reads the month's calls and marks the key spent at its cap", () => {
        const set = { ...NO_KEY_LIMITS, requestsPerMonth: 100 };
        const spend = (requestsThisMonth: number) => ({ requestsToday: 0, tokensToday: 0, tokensThisMonth: 0, requestsThisMonth });
        expect(limits.allowanceState(set, spend(99))).toBe("ready");
        expect(limits.allowanceState(set, spend(100))).toBe("limit_month");
        // A spend read before calls a month were counted is zero, not spent.
        expect(limits.allowanceState(set, { requestsToday: 0, tokensToday: 0, tokensThisMonth: 0 })).toBe("ready");
    });

    it("is read from the recorded calls, three grouped queries whatever the number of keys", async () => {
        db.today = [{ keyId: "a", _count: { _all: 3 }, _sum: { inputTokens: 10, outputTokens: 5 } }];
        db.month = [{ keyId: "a", _sum: { inputTokens: 100, outputTokens: 50 } }];
        db.monthCalls = [{ keyId: "a", _count: { _all: 40 } }];
        const spend = await limits.keySpend(["a", "b", "a"], new Date("2026-11-30T10:00:00Z"));
        expect(db.calls).toBe(3);
        expect(spend.get("a")).toEqual({ requestsToday: 3, tokensToday: 15, tokensThisMonth: 150, requestsThisMonth: 40 });
        expect(spend.has("b")).toBe(false);
    });
});

describe("the spend cache", () => {
    it("serves a key read in the last few seconds without another query", async () => {
        const now = new Date("2026-11-30T10:00:00Z");
        db.today = [{ keyId: "a", _count: { _all: 1 }, _sum: { inputTokens: 1, outputTokens: 1 } }];
        await limits.keySpend(["a"], now);
        expect(db.calls).toBe(3);
        await limits.keySpend(["a"], new Date(now.getTime() + 1_000));
        expect(db.calls).toBe(3);
        // Past the TTL it is read again.
        await limits.keySpend(["a"], new Date(now.getTime() + limits.SPEND_TTL_MS + 1));
        expect(db.calls).toBe(6);
    });

    it("does not carry yesterday's spend into a new day", async () => {
        const late = new Date("2026-11-30T23:59:59Z");
        db.today = [{ keyId: "a", _count: { _all: 9 }, _sum: { inputTokens: 0, outputTokens: 0 } }];
        await limits.keySpend(["a"], late);
        db.today = [];
        const morning = await limits.keySpend(["a"], new Date("2026-12-01T00:00:01Z"));
        expect(db.calls).toBe(6);
        expect(morning.get("a")).toBeUndefined();
    });
});

describe("memory stays bounded", () => {
    it("forgets the oldest key past the limit", () => {
        const one = { ...NO_KEY_LIMITS, requestsPerMinute: 5 };
        for (let i = 0; i < limits.TRACKED_KEYS_MOST + 50; i++) limits.admit(`key-${i}`, one, 1_000);
        expect(limits.trackedKeys().started).toBe(limits.TRACKED_KEYS_MOST);
        for (let i = 0; i < limits.TRACKED_KEYS_MOST + 50; i++) limits.noteKeyTokens(`t-${i}`, 1, 1_000);
        expect(limits.trackedKeys().tokens).toBe(limits.TRACKED_KEYS_MOST);
    });
});

describe("when every key is capped", () => {
    const capped = { ...NO_KEY_LIMITS, requestsPerDay: 10 };
    const monthly = { ...NO_KEY_LIMITS, tokensPerMonth: 10 };

    it("names the earliest reset among the spent keys", () => {
        const now = new Date("2026-11-30T22:00:00Z");
        const spentDay = { requestsToday: 10, tokensToday: 0, tokensThisMonth: 0 };
        const spentMonth = { requestsToday: 0, tokensToday: 0, tokensThisMonth: 10 };
        expect(limits.quotaRetryAfterSeconds([{ limits: capped, spend: spentDay }], now)).toBe(2 * 3600);
        expect(limits.quotaRetryAfterSeconds([{ limits: monthly, spend: spentMonth }], now)).toBe(2 * 3600);
        expect(
            limits.quotaRetryAfterSeconds([{ limits: monthly, spend: spentMonth }], new Date("2026-11-10T00:00:00Z"))
        ).toBe(21 * 86_400);
        expect(limits.quotaRetryAfterSeconds([{ limits: capped, spend: undefined }], now)).toBeNull();
    });

    it("answers quota_exceeded with a Retry-After only when no step is left", async () => {
        const now = new Date("2026-11-30T23:00:00Z");
        db.today = [{ keyId: "k1", _count: { _all: 10 }, _sum: { inputTokens: 0, outputTokens: 0 } }];
        const plan = { steps: [{ spent: true, keyId: "k1", limits: capped }] };
        expect(await quotaRetryAfter(plan, [], now)).toBe(3600);
        expect(await quotaRetryAfter({ steps: [{ keyId: "k1", limits: capped }] }, [], now)).toBeNull();
        expect(await quotaRetryAfter(plan, [{}], now)).toBeNull();
        expect(await quotaRetryAfter(undefined, [], now)).toBeNull();
        const error = quotaError(3600);
        expect(error).toMatchObject({ type: "rate_limit_error", code: "quota_exceeded", status: 429, retryAfter: 3600 });
    });

    it("caps a month away at a day", async () => {
        const now = new Date("2026-11-02T00:00:00Z");
        db.month = [{ keyId: "m", _sum: { inputTokens: 20, outputTokens: 0 } }];
        const wait = await quotaRetryAfter({ steps: [{ spent: true, keyId: "m", limits: monthly }] }, undefined, now);
        expect(wait).toBe(86_400);
    });
});
