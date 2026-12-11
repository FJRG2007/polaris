/**
 * Budget alerts: 80% and 100% of a day or month cap, once per key, per
 * period, per level - claimed by a unique row so two processes never send
 * the same one - to the owner in their language, and to the deployment's
 * webhook with nothing secret in it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    keys: [] as Array<{ id: string; userId: string | null; name: string; provider: string; limits: string }>,
    claimed: new Set<string>(),
    notified: [] as Array<Record<string, unknown>>,
    settings: new Map<string, string | null>(),
    posted: [] as Array<{ address: string; body: string }>,
    pages: [] as Array<Record<string, unknown>>,
    spend: new Map<string, Record<string, number>>()
}));

vi.mock("@polaris/db", () => ({
    VISIBLE_USER: {},
    prisma: {
        userModelKey: {
            findMany: vi.fn(async (args: { where: { id?: { gt: string } }; take: number }) => {
                state.pages.push(args);
                const after = args.where.id?.gt;
                return state.keys.filter((key) => !after || key.id > after).slice(0, args.take);
            })
        },
        modelKeyBudgetAlert: {
            create: vi.fn(async ({ data }: { data: { keyId: string; period: string; level: number } }) => {
                const key = `${data.keyId}|${data.period}|${data.level}`;
                if (state.claimed.has(key)) throw Object.assign(new Error("unique"), { code: "P2002" });
                state.claimed.add(key);
                return data;
            }),
            deleteMany: vi.fn(async () => ({ count: 0 }))
        },
        user: { findMany: vi.fn(async () => [{ id: "admin-1" }, { id: "admin-2" }]) }
    }
}));
vi.mock("@/lib/polar/router/limits", async (original) => {
    const real = await original<typeof import("@/lib/polar/router/limits")>();
    return {
        ...real,
        keySpend: vi.fn(async (ids: string[]) => new Map(ids.filter((id) => state.spend.has(id)).map((id) => [id, state.spend.get(id)!])))
    };
});
vi.mock("@/lib/notifications/dispatch", () => ({
    notify: vi.fn(async (input: Record<string, unknown>) => {
        state.notified.push(input);
        return {};
    })
}));
vi.mock("@/lib/notifications/notice-words", async () => {
    const { translatorFor } = await import("@/lib/i18n/translate");
    return { wordsFor: async (userId: string, namespace: "polar") => translatorFor(userId === "es-user" ? "es-ES" : "en-US", namespace) };
});
vi.mock("@/lib/i18n/locale-service", () => ({ getUserLocale: async (userId: string) => (userId === "es-user" ? "es-ES" : "en-US") }));
vi.mock("@/lib/agents/model-key-providers", () => ({ modelProviderName: (slug: string) => (slug === "groq" ? "Groq" : slug) }));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => state.settings.get(key) ?? null,
    setSetting: async (key: string, value: string | null) => void state.settings.set(key, value)
}));
vi.mock("@/lib/safe-fetch", () => ({
    configuredRequest: vi.fn(async (address: string, init: { body: string }) => {
        state.posted.push({ address, body: init.body });
        return new Response(null, { status: 204 });
    })
}));

const alerts = await import("@/lib/agents/key-budget-alerts");
const { NO_KEY_LIMITS } = await import("@/lib/agents/key-limits");

const NOW = new Date("2026-11-30T12:00:00Z");

beforeEach(() => {
    state.keys = [];
    state.claimed.clear();
    state.notified = [];
    state.settings.clear();
    state.posted = [];
    state.pages = [];
    state.spend.clear();
});

describe("which share of a cap is reached", () => {
    it("is 80 from four fifths and 100 at the cap", () => {
        expect(alerts.levelOf(79, 100)).toBeNull();
        expect(alerts.levelOf(80, 100)).toBe(80);
        expect(alerts.levelOf(99, 100)).toBe(80);
        expect(alerts.levelOf(100, 100)).toBe(100);
        expect(alerts.levelOf(150, 100)).toBe(100);
        expect(alerts.levelOf(5, 0)).toBeNull();
    });

    it("keeps one crossing a period, the highest, and names the UTC periods", () => {
        expect(alerts.periodsOf(NOW)).toEqual({ day: "d:2026-11-30", month: "m:2026-11" });
        const limits = { ...NO_KEY_LIMITS, requestsPerDay: 10, tokensPerDay: 1000, tokensPerMonth: 10_000, requestsPerMonth: 500 };
        const spend = { requestsToday: 8, tokensToday: 1000, tokensThisMonth: 1000, requestsThisMonth: 450 };
        const found = alerts.budgetCrossings(limits, spend, NOW);
        expect(found).toEqual([
            { period: "d:2026-11-30", scope: "day", level: 100, field: "tokensPerDay", used: 1000, cap: 1000 },
            { period: "m:2026-11", scope: "month", level: 80, field: "requestsPerMonth", used: 450, cap: 500 }
        ]);
        expect(alerts.budgetCrossings(NO_KEY_LIMITS, spend, NOW)).toEqual([]);
        expect(alerts.budgetCrossings(limits, undefined, NOW)).toEqual([]);
    });
});

describe("the sweep", () => {
    it("announces a crossing once to the owner, and never again in the same period", async () => {
        state.keys = [{ id: "k1", userId: "u1", name: "free-1", provider: "groq", limits: '{"requestsPerDay":10}' }];
        state.spend.set("k1", { requestsToday: 8, tokensToday: 0, tokensThisMonth: 0, requestsThisMonth: 8 });
        expect(await alerts.sweepKeyBudgets(NOW)).toEqual({ looked: 1, sent: 1 });
        expect(state.notified).toHaveLength(1);
        expect(state.notified[0]).toMatchObject({ userId: "u1", event: "polar.keyBudget", level: "info" });
        expect(String(state.notified[0]!.title)).toContain("free-1");
        expect(await alerts.sweepKeyBudgets(NOW)).toEqual({ looked: 1, sent: 0 });
        expect(state.notified).toHaveLength(1);
        // Reaching the cap is its own announcement.
        state.spend.set("k1", { requestsToday: 10, tokensToday: 0, tokensThisMonth: 0, requestsThisMonth: 10 });
        await alerts.sweepKeyBudgets(NOW);
        expect(state.notified).toHaveLength(2);
        expect(state.notified[1]).toMatchObject({ level: "warning" });
        // The next day starts over.
        await alerts.sweepKeyBudgets(new Date("2026-12-01T09:00:00Z"));
        expect(state.notified).toHaveLength(3);
    });

    it("lets only one of two processes send: the second meets the unique row", async () => {
        state.keys = [{ id: "k1", userId: "u1", name: "free-1", provider: "groq", limits: '{"requestsPerDay":10}' }];
        state.spend.set("k1", { requestsToday: 10, tokensToday: 0, tokensThisMonth: 0 });
        const [a, b] = await Promise.all([alerts.sweepKeyBudgets(NOW), alerts.sweepKeyBudgets(NOW)]);
        expect(a.sent + b.sent).toBe(1);
        expect(state.notified).toHaveLength(1);
    });

    it("tells every administrator about the deployment's key, in each one's language", async () => {
        state.keys = [{ id: "k2", userId: null, name: "shared", provider: "groq", limits: '{"tokensPerMonth":100}' }];
        state.spend.set("k2", { requestsToday: 0, tokensToday: 0, tokensThisMonth: 100 });
        await alerts.sweepKeyBudgets(NOW);
        expect(state.notified.map((notice) => notice.userId)).toEqual(["admin-1", "admin-2"]);
        expect(state.notified[0]).toMatchObject({ audience: "admins", href: "/admin/apps/polar/settings/providers" });
    });

    it("writes to the owner in their own language", async () => {
        state.keys = [{ id: "k3", userId: "es-user", name: "mia", provider: "groq", limits: '{"requestsPerDay":10}' }];
        state.spend.set("k3", { requestsToday: 10, tokensToday: 0, tokensThisMonth: 0 });
        await alerts.sweepKeyBudgets(NOW);
        expect(String(state.notified[0]!.title)).toContain("llegó a su límite diario");
    });

    it("posts to the webhook what crossed and nothing secret", async () => {
        state.settings.set(alerts.BUDGET_WEBHOOK_SETTING, "https://hooks.example.com/x");
        state.keys = [{ id: "k1", userId: "u1", name: "free-1", provider: "groq", limits: '{"requestsPerDay":10}' }];
        state.spend.set("k1", { requestsToday: 10, tokensToday: 0, tokensThisMonth: 0 });
        await alerts.sweepKeyBudgets(NOW);
        expect(state.posted).toHaveLength(1);
        const body = JSON.parse(state.posted[0]!.body);
        expect(body).toMatchObject({ event: "polar.key.budget", level: 100, scope: "day", key: { id: "k1", owner: "account" } });
        expect(state.posted[0]!.body).not.toContain("u1");
    });

    it("only calls a webhook that is a well-formed https address", () => {
        expect(alerts.webhookAddressOf("https://hooks.example.com/a")).toBe("https://hooks.example.com/a");
        expect(alerts.webhookAddressOf("http://hooks.example.com/a")).toBeNull();
        expect(alerts.webhookAddressOf("https://")).toBeNull();
        expect(alerts.webhookAddressOf(`https://a.com/${"x".repeat(2_100)}`)).toBeNull();
        expect(alerts.webhookAddressOf(null)).toBeNull();
    });

    it("reads keys a bounded page at a time, carrying on from a cursor", async () => {
        state.keys = Array.from({ length: alerts.ALERT_PAGE + 3 }, (_, index) => ({
            id: `k${String(index).padStart(5, "0")}`,
            userId: "u1",
            name: `n${index}`,
            provider: "groq",
            limits: '{"requestsPerDay":10}'
        }));
        const run = await alerts.sweepKeyBudgets(NOW);
        expect(run.looked).toBe(alerts.ALERT_PAGE + 3);
        expect(state.pages.every((page) => page.take === alerts.ALERT_PAGE)).toBe(true);
        expect(state.pages[1]).toMatchObject({ where: { id: { gt: `k${String(alerts.ALERT_PAGE - 1).padStart(5, "0")}` } } });
    });
});
