/**
 * The periodic key health probe: only a confirmed 401/403 refuses a key,
 * anything else is unknown and never changes its standing, failures back off,
 * each key is claimed before it is asked, a run is bounded, and the two
 * providers that publish a quota have it read.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    candidates: [] as Array<Record<string, unknown>>,
    takes: [] as number[],
    updates: [] as Array<{ where: Record<string, unknown>; data: Record<string, unknown> }>,
    claimRefused: new Set<string>(),
    answers: new Map<string, { check: unknown; body: unknown }>(),
    asked: [] as string[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        userModelKey: {
            updateMany: vi.fn(async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
                state.updates.push(args);
                const claiming = "probeDueAt" in args.where;
                if (claiming && state.claimRefused.has(String(args.where.id))) return { count: 0 };
                return { count: 1 };
            })
        }
    }
}));
vi.mock("@/lib/agents/account-probe", () => ({
    probedByAccount: (candidate: { secret: string | null; provider: string }) =>
        !candidate.secret || candidate.provider === "venice",
    probeAccount: vi.fn(async () => ({ kind: "unsupported" }))
}));
vi.mock("@/lib/agents/model-keys", () => ({
    SIGNIN_EXPIRED_REASON: "signin",
    probeCandidates: vi.fn(async (_now: Date, take: number) => {
        state.takes.push(take);
        return state.candidates.slice(0, take);
    })
}));
vi.mock("@/lib/agents/provider-key-check", () => ({
    providerIsCheckable: (provider: string) => provider !== "venice",
    probeProviderKey: vi.fn(async (provider: string, secret: string) => {
        state.asked.push(`${provider}:${secret}`);
        const answer = state.answers.get(provider);
        if (!answer) throw new Error("network");
        return answer;
    })
}));
vi.mock("@/lib/integrations/provider-pause", () => ({ whileServing: vi.fn() }));

const probe = await import("@/lib/agents/key-probe");
const { readQuota, probeViewOf, quotaOf } = await import("@/lib/agents/key-probe-view");

const NOW = new Date("2026-11-30T12:00:00Z");
const candidate = (id: string, provider: string, extra: Record<string, unknown> = {}) => ({
    id,
    userId: "u1",
    provider,
    secret: "sk-test-123456789",
    workspaceId: null,
    coolingReason: null,
    probeState: "unknown",
    probeFailures: 0,
    probeDueAt: null,
    ...extra
});
const updatesOf = (id: string) => state.updates.filter((update) => update.where.id === id && !("probeDueAt" in update.where));

beforeEach(() => {
    state.candidates = [];
    state.takes = [];
    state.updates = [];
    state.claimRefused.clear();
    state.answers.clear();
    state.asked = [];
});

describe("what a probe concludes", () => {
    it("refuses only on the provider's own 401 or 403", () => {
        expect(probe.probeOutcome({ state: "valid" })).toBe("ready");
        expect(probe.probeOutcome({ state: "rejected", code: "invalid", reason: "" })).toBe("refused");
        expect(probe.probeOutcome({ state: "rejected", code: "forbidden", reason: "" })).toBe("refused");
        expect(probe.probeOutcome({ state: "rejected", code: "workspace", reason: "" })).toBe("unknown");
        for (const code of ["rate_limited", "network", "unknown", "unsupported"] as const) {
            expect(probe.probeOutcome({ state: "unverified", code, reason: "" })).toBe("unknown");
        }
    });

    it("never lets unknown undo a refusal, and reads unknown as unknown otherwise", () => {
        expect(probe.stateAfter("refused", "unknown")).toBe("refused");
        expect(probe.stateAfter("ready", "unknown")).toBe("unknown");
        expect(probe.stateAfter("refused", "ready")).toBe("ready");
    });

    it("backs off exponentially while nothing is learned, capped at a day, with a spread", () => {
        expect(probe.nextProbeDelay("unknown", 0, 0.5)).toBe(probe.PROBE_BACKOFF_BASE_MS);
        expect(probe.nextProbeDelay("unknown", 1, 0.5)).toBe(2 * probe.PROBE_BACKOFF_BASE_MS);
        expect(probe.nextProbeDelay("unknown", 3, 0.5)).toBe(8 * probe.PROBE_BACKOFF_BASE_MS);
        expect(probe.nextProbeDelay("unknown", 40, 0.5)).toBe(probe.PROBE_BACKOFF_MOST_MS);
        expect(probe.nextProbeDelay("ready", 7, 0.5)).toBe(probe.PROBE_READY_EVERY_MS);
        expect(probe.nextProbeDelay("refused", 0, 0.5)).toBe(probe.PROBE_REFUSED_EVERY_MS);
        expect(probe.nextProbeDelay("ready", 0, 0)).toBe(Math.round(probe.PROBE_READY_EVERY_MS * 0.9));
        expect(probe.nextProbeDelay("ready", 0, 0.9999999)).toBeLessThanOrEqual(Math.round(probe.PROBE_READY_EVERY_MS * 1.1));
    });
});

describe("a run", () => {
    it("marks a working key ready and a 401 refused, cooling the refused one", async () => {
        state.candidates = [candidate("k1", "groq"), candidate("k2", "openai")];
        state.answers.set("groq", { check: { state: "valid" }, body: null });
        state.answers.set("openai", { check: { state: "rejected", code: "invalid", reason: "" }, body: null });
        const run = await probe.probeDueKeys({ now: NOW, staggerMs: 0, random: () => 0.5 });
        expect(run).toMatchObject({ probed: 2, ready: 1, refused: 1 });
        expect(updatesOf("k1")[0]!.data).toMatchObject({ probeState: "ready", probeFailures: 0, probedAt: NOW });
        expect(updatesOf("k1")[0]!.data).not.toHaveProperty("coolingReason");
        expect(updatesOf("k2")[0]!.data).toMatchObject({ probeState: "refused", coolingReason: "key" });
        const due = updatesOf("k2")[0]!.data.probeDueAt as Date;
        expect(due.getTime() - NOW.getTime()).toBe(probe.PROBE_REFUSED_EVERY_MS);
    });

    it("never refuses on a transport error, and backs the key off", async () => {
        state.candidates = [candidate("k1", "groq", { probeState: "ready", probeFailures: 2 })];
        const run = await probe.probeDueKeys({ now: NOW, staggerMs: 0, random: () => 0.5 });
        expect(run.unknown).toBe(1);
        const data = updatesOf("k1")[0]!.data;
        expect(data).toMatchObject({ probeState: "unknown", probeFailures: 3 });
        expect(data).not.toHaveProperty("coolingReason");
        expect((data.probeDueAt as Date).getTime() - NOW.getTime()).toBe(4 * probe.PROBE_BACKOFF_BASE_MS);
    });

    it("puts a key refused before back in rotation once it works", async () => {
        state.candidates = [candidate("k1", "groq", { probeState: "refused", coolingReason: "key" })];
        state.answers.set("groq", { check: { state: "valid" }, body: null });
        await probe.probeDueKeys({ now: NOW, staggerMs: 0 });
        const clear = updatesOf("k1").find((update) => update.where.coolingReason === "key");
        expect(clear?.data).toEqual({ coolingUntil: null, coolingReason: null });
    });

    it("skips a key another process claimed first", async () => {
        state.candidates = [candidate("k1", "groq"), candidate("k2", "groq")];
        state.claimRefused.add("k1");
        state.answers.set("groq", { check: { state: "valid" }, body: null });
        const run = await probe.probeDueKeys({ now: NOW, staggerMs: 0 });
        expect(run.probed).toBe(1);
        expect(state.asked).toHaveLength(1);
    });

    it("leaves a key it cannot probe for a week without asking anyone", async () => {
        state.candidates = [candidate("k1", "venice"), candidate("k2", "groq", { secret: null })];
        const run = await probe.probeDueKeys({ now: NOW, staggerMs: 0 });
        expect(run).toMatchObject({ probed: 0, skipped: 2 });
        expect(state.asked).toEqual([]);
        expect((updatesOf("k1")[0]!.data.probeDueAt as Date).getTime() - NOW.getTime()).toBe(probe.PROBE_UNPROBEABLE_MS);
    });

    it("reads a bounded batch, whatever is asked for", async () => {
        await probe.probeDueKeys({ now: NOW, batch: 10_000, staggerMs: 0 });
        await probe.probeDueKeys({ now: NOW, staggerMs: 0 });
        expect(state.takes).toEqual([200, probe.PROBE_BATCH]);
    });

    it("keeps OpenRouter's quota from the probe's own answer", async () => {
        state.candidates = [candidate("k1", "openrouter")];
        state.answers.set("openrouter", {
            check: { state: "valid" },
            body: { data: { limit: 10, limit_remaining: 7.5, usage: 2.5 } }
        });
        await probe.probeDueKeys({ now: NOW, staggerMs: 0 });
        expect(JSON.parse(String(updatesOf("k1")[0]!.data.probeQuota))).toEqual({ remaining: 7.5, limit: 10, unit: "usd" });
    });
});

describe("quota answers", () => {
    it("reads OpenRouter and SiliconFlow, and nothing it cannot vouch for", () => {
        expect(readQuota("openrouter", { data: { limit: null, limit_remaining: null, usage: 3 } })).toEqual({
            remaining: null,
            limit: null,
            unit: "usd"
        });
        expect(readQuota("siliconflow", { data: { balance: "1.5", totalBalance: "12.25" } })).toEqual({
            remaining: 12.25,
            limit: null,
            unit: "cny"
        });
        expect(readQuota("groq", { data: { limit: 5 } })).toBeNull();
        expect(readQuota("openrouter", "nope")).toBeNull();
        expect(readQuota("siliconflow", { data: {} })).toBeNull();
    });

    it("reads a stored probe back for a screen", () => {
        expect(probeViewOf({})).toBeUndefined();
        expect(probeViewOf({ probeState: "weird", probedAt: null, probeQuota: null })).toEqual({ state: "unknown", at: null, quota: null });
        const view = probeViewOf({ probeState: "ready", probedAt: NOW, probeQuota: '{"remaining":1,"limit":2,"unit":"usd"}' });
        expect(view).toEqual({ state: "ready", at: NOW.toISOString(), quota: { remaining: 1, limit: 2, unit: "usd" } });
        expect(quotaOf("{not json")).toBeNull();
        expect(quotaOf({ remaining: 1, unit: "gold" })).toBeNull();
    });
});
