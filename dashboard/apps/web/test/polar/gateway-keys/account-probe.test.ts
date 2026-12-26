/**
 * The accounts a model list cannot answer for: each kind gets its own call, a
 * refusal is classified as a turn's would be, and the row is cooled so the
 * router steps over it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    candidates: [] as Array<Record<string, unknown>>,
    updates: [] as Array<{ where: Record<string, unknown>; data: Record<string, unknown> }>,
    sent: [] as string[],
    status: 200,
    body: "{}",
    access: { state: "ready", stored: "plan" } as { state: string; stored?: string },
    flagged: [] as string[],
    bedrock: null as null | { status: number; type: string | null }
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        userModelKey: {
            updateMany: vi.fn(async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
                state.updates.push(args);
                return { count: 1 };
            })
        }
    }
}));
vi.mock("@/lib/agents/model-keys", () => ({
    SIGNIN_EXPIRED_REASON: "signin",
    probeCandidates: vi.fn(async () => state.candidates),
    signinRowById: vi.fn(),
    unwrapLogin: vi.fn(),
    flagSigninExpired: vi.fn(async (id: string) => void state.flagged.push(id))
}));
vi.mock("@/lib/agents/chatgpt-plan-credential", () => ({
    CHATGPT_PLAN_ENV: "CODEX_CHATGPT_AUTH",
    planAccessForRow: vi.fn(async () => state.access)
}));
vi.mock("@/lib/agents/plan-models", () => ({
    planCredential: () => ({ token: "plan-token", accountId: null }),
    planModelsRequest: vi.fn(async () => {
        state.sent.push("chatgpt:models");
        return { status: state.status, json: null };
    })
}));
vi.mock("@/lib/agents/provider-login-http", () => ({
    loginRequest: vi.fn(async (url: string) => {
        state.sent.push(url);
        return { status: state.status, json: JSON.parse(state.body) };
    })
}));
vi.mock("@/lib/safe-fetch", async (original) => ({
    ...(await original<Record<string, unknown>>()),
    configuredRequest: vi.fn(async (url: string) => {
        state.sent.push(url);
        return { status: state.status, headers: new Headers() };
    }),
    readAtMost: vi.fn(async () => new TextEncoder().encode(state.body))
}));
vi.mock("@/lib/marketplace/bedrock", () => {
    class BedrockListError extends Error {
        constructor(
            readonly reason: string,
            readonly status: number,
            readonly type: string | null
        ) {
            super("refused");
        }
    }
    return {
        BedrockListError,
        listBedrock: vi.fn(async () => {
            state.sent.push("bedrock:list");
            if (state.bedrock) throw new BedrockListError("permission", state.bedrock.status, state.bedrock.type);
            return { models: [] };
        })
    };
});
vi.mock("@/lib/agents/cloud-credentials", async (original) => ({
    ...(await original<Record<string, unknown>>()),
    readCloudSecret: (secret: string) => (secret === "cloud" ? { provider: "amazon-bedrock" } : null)
}));
vi.mock("@/lib/integrations/provider-pause", () => ({ whileServing: vi.fn() }));

const { probeDueKeys } = await import("@/lib/agents/key-probe");

const NOW = new Date("2026-12-26T12:00:00Z");
const signin = (slug: string) => `agent-signin-${slug}`;
const candidate = (provider: string, extra: Record<string, unknown> = {}) => ({
    id: "row",
    userId: "u1",
    provider,
    secret: null,
    stored: "sk-test-123456789",
    signin: null,
    workspaceId: null,
    coolingReason: null,
    probeState: "unknown",
    probeFailures: 0,
    probeDueAt: null,
    ...extra
});

async function probe(one: Record<string, unknown>) {
    state.candidates = [one];
    await probeDueKeys({ now: NOW, staggerMs: 0, random: () => 0.5 });
    // The claim is the write whose condition names the due time.
    const writes = state.updates.filter((update) => !("probeDueAt" in update.where));
    return {
        result: writes.find((write) => "probeState" in write.data)!.data,
        cooled: writes.find((write) => write.data.coolingReason)?.data.coolingReason ?? null,
        writes
    };
}

beforeEach(() => {
    state.updates = [];
    state.sent = [];
    state.flagged = [];
    state.status = 200;
    state.body = "{}";
    state.access = { state: "ready", stored: "plan" };
    state.bedrock = null;
});

const PLAN = candidate(signin("codex-chatgpt-auth"), { signin: { id: "row" } });
const CLAUDE = candidate(signin("claude-code-oauth-token"), { stored: "sk-ant-oat01-test" });
const COPILOT = candidate("github-copilot", {
    stored: JSON.stringify({ kind: "oauth", access: "gho_test", refresh: "", expires: 0 })
});
const BEDROCK = candidate("amazon-bedrock", { stored: "cloud" });

describe("account probe", () => {
    it("asks a ChatGPT plan for its model list, never a completion", async () => {
        const { result } = await probe(PLAN);
        expect(state.sent).toEqual(["chatgpt:models"]);
        expect(result.probeState).toBe("ready");
    });

    it("flags a ChatGPT plan the issuer refused", async () => {
        state.status = 401;
        const { result } = await probe(PLAN);
        expect(result.probeState).toBe("refused");
        expect(state.flagged).toEqual(["row"]);
    });

    it("cools a Claude plan token that is refused or rate limited", async () => {
        state.status = 401;
        await probe(CLAUDE);
        expect(state.flagged).toEqual(["row"]);
        expect(state.sent[0]).toContain("api.anthropic.com/v1/models");
        state.updates = [];
        state.status = 429;
        expect((await probe(CLAUDE)).cooled).toBe("rate");
    });

    it("asks Copilot about the account and cools a refused token", async () => {
        state.status = 401;
        const { result, cooled } = await probe(COPILOT);
        expect(state.sent[0]).toContain("copilot_internal/user");
        expect(result.probeState).toBe("refused");
        expect(cooled).toBe("key");
    });

    it("refuses a Bedrock key AWS does not accept, not one that only cannot list", async () => {
        state.bedrock = { status: 403, type: "UnrecognizedClientException" };
        expect((await probe(BEDROCK)).cooled).toBe("key");
        state.updates = [];
        state.bedrock = { status: 403, type: "AccessDeniedException" };
        const { result, cooled } = await probe(BEDROCK);
        expect(result.probeState).toBe("unknown");
        expect(cooled).toBeNull();
    });

    it("cools a Venice account with no balance", async () => {
        state.body = JSON.stringify({ data: { accessPermitted: true, balances: { USD: 0, DIEM: 0 } } });
        const { result, cooled } = await probe(candidate("venice", { secret: "sk-test-123456789" }));
        expect(state.sent[0]).toContain("api_keys/rate_limits");
        expect(result.probeState).toBe("limited");
        expect(cooled).toBe("credit");
    });

    it("sends one token to a provider with no key check, and reads an empty account", async () => {
        state.status = 402;
        state.body = JSON.stringify({ error: { message: "Insufficient credits" } });
        const { result, cooled } = await probe(candidate("cantrustai", { secret: "sk-test-123456789" }));
        expect(state.sent[0]).toContain("cantrustai.xyz/v1/chat/completions");
        expect(result.probeState).toBe("limited");
        expect(cooled).toBe("credit");
    });

    it("ends a credit cool-down once that completion answers", async () => {
        const { writes } = await probe(candidate("free-ai", { secret: "sk-test-123456789", coolingReason: "credit" }));
        expect(writes.some((write) => write.data.coolingReason === null)).toBe(true);
    });

    it("says a machine login is not checked, without a call", async () => {
        const { result } = await probe(candidate(signin("cursor-home-login"), { stored: "home" }));
        expect(state.sent).toEqual([]);
        expect(result.probeState).toBe("unsupported");
    });
});
