import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    keyId: string;
    userId: string;
    [key: string]: unknown;
}

const state = vi.hoisted(() => ({
    rows: new Map<string, Record<string, any>>(),
    keys: [] as Array<{ id: string; userId: string; provider: string }>
}));

const matches = (row: Record<string, any>, where: Record<string, any>): boolean =>
    Object.entries(where).every(([field, want]) => {
        const has = row[field];
        if (want instanceof Date) return has instanceof Date && has.getTime() === want.getTime();
        if (want && typeof want === "object") {
            if ("in" in want) return want.in.includes(has);
            if ("lte" in want) return has <= want.lte;
            if ("gte" in want) return has >= want.gte;
        }
        return has === want;
    });

vi.mock("@polaris/db", () => ({
    prisma: {
        userModelKey: {
            findMany: async ({ where }: { where: Record<string, any> }) =>
                state.keys.filter((key) =>
                    matches(key, { userId: where.userId, provider: where.provider })
                )
        },
        polarPlanUsage: {
            findMany: async ({ where }: { where: Record<string, any> }) =>
                [...state.rows.values()].filter((row) => matches(row, where)),
            findUnique: async ({ where }: { where: { keyId: string } }) =>
                state.rows.get(where.keyId) ?? null,
            upsert: async ({ where, create, update }: Record<string, any>) => {
                const found = state.rows.get(where.keyId);
                const row = found
                    ? { ...found, ...update }
                    : { reading: null, checkedAt: null, failures: 0, ...create };
                state.rows.set(where.keyId, row);
                return row;
            },
            updateMany: async ({ where, data }: Record<string, any>) => {
                let count = 0;
                for (const [id, row] of state.rows)
                    if (matches(row, where)) {
                        state.rows.set(id, { ...row, ...data });
                        count += 1;
                    }
                return { count };
            }
        },
        agentSession: { findUnique: async () => null }
    }
}));
vi.mock("@/lib/agents/agent-signins", () => ({ signinSlug: (env: string) => `agent-${env}` }));
vi.mock("@/lib/polar/claude-subscription/accounts", () => ({ claudePlanTypeOf: () => "max" }));
vi.mock("@/lib/polar/claude-subscription/server-turns", () => ({ SUBSCRIPTION_ENV: "CLAUDE" }));
const signin = (id: string) => ({
    id,
    name: id,
    secret: `fake-token-${id}`,
    config: "{}",
    expired: false
});
vi.mock("@/lib/agents/model-keys", () => ({
    // Another person's sign-in comes back too, as a shared one would.
    signinRowsFor: async (_user: string, env: string) =>
        env === "CLAUDE" ? [signin("claude-a"), signin("claude-shared")] : [signin("codex-a")],
    signinRowFor: async () => signin("codex-a"),
    chatCredentialsFor: async () => []
}));
vi.mock("@/lib/agents/chatgpt-plan-credential", () => ({
    CHATGPT_PLAN_ENV: "CODEX",
    planTypeOf: () => "plus",
    planAccessForRow: async () => ({
        state: "ready",
        stored: Buffer.from(
            JSON.stringify({ tokens: { access_token: "fake", account_id: "acct-fake" } })
        ).toString("base64")
    })
}));
vi.mock("@/lib/safe-fetch", () => ({ configuredRequest: vi.fn(), readCapped: vi.fn() }));

const service = await import("@/lib/polar/plan-usage/service");

const NOW = Date.parse("2026-12-31T10:00:00Z");
const MINUTE = 60_000;
type Call = { url: string; method: string; body?: string };
const calls: Call[] = [];
let answer: (url: string) => { status: number; json: unknown; headers?: Record<string, string> };
const request = async (url: string, init: { method: string; body?: string }) => {
    calls.push({ url, method: init.method, body: init.body });
    return { headers: {}, ...answer(url) };
};
const claudeOk = () => ({ status: 200, json: { five_hour: { utilization: 40 } } });
const claudeCalls = () => calls.filter((call) => call.url.includes("anthropic")).length;

beforeEach(() => {
    state.rows.clear();
    state.keys = [
        { id: "claude-a", userId: "me", provider: "agent-CLAUDE" },
        { id: "claude-shared", userId: "someone-else", provider: "agent-CLAUDE" }
    ];
    calls.length = 0;
    answer = claudeOk;
});

describe("plan usage reads", () => {
    it("reads only the person's own accounts", async () => {
        const accounts = await service.planUsageFor("me", { request, now: NOW });
        expect(accounts.map((account) => account.id)).toEqual(["claude-a"]);
        expect(await service.planUsageFor("nobody", { request, now: NOW })).toEqual([]);
    });

    it("asks once for many viewers and not again before it is due", async () => {
        await Promise.all([1, 2, 3].map(() => service.planUsageFor("me", { request, now: NOW })));
        await service.planUsageFor("me", { request, now: NOW + MINUTE });
        expect(claudeCalls()).toBe(1);
        // By hand, but never more often than Claude's five minutes.
        await service.planUsageFor("me", { request, force: true, now: NOW + 4 * MINUTE });
        expect(claudeCalls()).toBe(1);
        await service.planUsageFor("me", { request, force: true, now: NOW + 6 * MINUTE });
        expect(claudeCalls()).toBe(2);
    });

    it("waits as long as a 429 asks and keeps the last figures", async () => {
        await service.planUsageFor("me", { request, now: NOW });
        answer = () => ({ status: 429, json: null, headers: { "retry-after": "3600" } });
        const [account] = await service.planUsageFor("me", { request, now: NOW + 16 * MINUTE });
        expect(account!.reading.status).toBe("rate-limited");
        expect(account!.reading.windows[0]!.usedPercent).toBe(40);
        expect((state.rows.get("claude-a") as Row).nextReadAt).toEqual(new Date(NOW + 76 * MINUTE));
        // Nor by hand, while the provider asked to wait.
        await service.planUsageFor("me", { request, force: true, now: NOW + 30 * MINUTE });
        expect(claudeCalls()).toBe(2);
    });

    it("asks a sign-in without the scope again only a day later", async () => {
        answer = () => ({ status: 403, json: null });
        const [account] = await service.planUsageFor("me", { request, now: NOW });
        expect(account!.reading.status).toBe("no-access");
        await service.planUsageFor("me", { request, now: NOW + 23 * 60 * MINUTE });
        expect(claudeCalls()).toBe(1);
    });

    it("sweeps only accounts looked at within a day", async () => {
        await service.planUsageFor("me", { request, now: NOW });
        expect(await service.sweepPlanUsage(NOW + 16 * MINUTE, request)).toBe(1);
        expect(claudeCalls()).toBe(2);
        expect(await service.sweepPlanUsage(NOW + 26 * 60 * MINUTE, request)).toBe(0);
    });

    it("keeps what a running session reports, for that person's account only", async () => {
        const window = { kind: "session" as const, label: null, usedPercent: 55, resetsAt: null };
        await service.noteClaudeWindows("me", "claude-shared", [window], NOW);
        expect(state.rows.size).toBe(0);
        await service.noteClaudeWindows("me", null, [window], NOW);
        answer = () => ({ status: 403, json: null });
        const [account] = await service.planUsageFor("me", { request, now: NOW + MINUTE });
        // The sign-in cannot ask, and the figures a session gave stay good.
        expect(account!.reading).toMatchObject({ status: "ok", windows: [{ usedPercent: 55 }] });
    });
});

describe("the Codex reset", () => {
    beforeEach(() => {
        state.keys = [{ id: "codex-a", userId: "me", provider: "agent-CODEX" }];
        answer = (url) =>
            url.endsWith("/consume")
                ? { status: 200, json: { code: "reset" } }
                : { status: 200, json: { plan_type: "plus" } };
    });

    it("sends the request's key, spends once for a double click and reads again", async () => {
        const key = "00000000-0000-4000-8000-000000000001";
        const [first, second] = await Promise.all([
            service.redeemCodexReset("me", "codex-a", key, { request, now: NOW }),
            service.redeemCodexReset("me", "codex-a", key, { request, now: NOW })
        ]);
        expect([first, second]).toEqual(["reset", "reset"]);
        const posts = calls.filter((call) => call.method === "POST");
        expect(posts).toHaveLength(1);
        expect(JSON.parse(posts[0]!.body!)).toEqual({ redeem_request_id: key });
        expect(calls.at(-1)!.url).toContain("/wham/usage");
    });

    it("refuses another person's account and reports an unreadable answer as failed", async () => {
        expect(await service.redeemCodexReset("intruder", "codex-a", "k", { request })).toBe(
            "not-yours"
        );
        expect(calls).toHaveLength(0);
        answer = () => ({ status: 500, json: null });
        expect(await service.redeemCodexReset("me", "codex-a", "k", { request })).toBe("failed");
    });
});
