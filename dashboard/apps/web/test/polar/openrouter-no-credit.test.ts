/**
 * BUG-0097: an OpenRouter key on an account that never bought credit was
 * asked a paid model (402 "can only afford 50") every turn, and the only
 * free models it could fall to were the few the catalogue listed. Its
 * standing is now read from OpenRouter (`/api/v1/key`), and its free models
 * from OpenRouter's live list of free models that call tools; the turn moves
 * across them on a 429 and never asks a paid one.
 *
 * The providers' clients are fakes; resolution, plan and router are the real
 * code.
 */

import { generateText } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
    log: [] as Array<{ provider: string; model: string; maxOutputTokens: number | undefined }>,
    refuse: new Map<string, unknown>()
}));

vi.mock("@ai-sdk/mistral", async () => {
    const compatible = await import("@ai-sdk/openai-compatible");
    return {
        createMistral: () => (modelId: string) =>
            compatible.createOpenAICompatible({ name: "mistral", baseURL: "" })(modelId)
    };
});

vi.mock("@ai-sdk/openai-compatible", () => ({
    createOpenAICompatible:
        ({ name }: { name: string }) =>
        (modelId: string) => {
            const answer = async (options: { maxOutputTokens?: number }) => {
                calls.log.push({ provider: name, model: modelId, maxOutputTokens: options.maxOutputTokens });
                const refusal = calls.refuse.get(`${name}/${modelId}`);
                if (refusal) throw refusal;
                return {
                    content: [{ type: "text", text: `${modelId} answered` }],
                    finishReason: { unified: "stop", raw: "stop" },
                    usage: {
                        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
                        outputTokens: { total: 1, text: 1, reasoning: 0 }
                    },
                    warnings: []
                };
            };
            return {
                specificationVersion: "v4",
                provider: `${name}.chat`,
                modelId,
                supportedUrls: {},
                doGenerate: answer,
                doStream: answer
            };
        }
}));

vi.mock("@/lib/polar/access", () => ({
    polarAccessFor: async () => ({ use: true, spend: false }),
    polarKeySources: async () =>
        new Map([["openrouter", "own"]]),
    polarCredentialFor: async (_user: string, provider: string) => ({
        provider,
        secret: `${provider}-key`,
        source: "own",
        keyId: `${provider}-row`
    }),
    polarCredentialsFor: async (_user: string, provider: string) => [
        { provider, secret: `${provider}-key`, source: "own", keyId: `${provider}-row` }
    ],
    // The free stand-in is for people with no key of their own: not this one.
    zenFreeAllowed: async () => false
}));

vi.mock("@polaris/db", async (original) => {
    const actual = await original<typeof import("@polaris/db")>();
    const rows = { updateMany: async () => ({ count: 1 }) };
    return {
        ...actual,
        prisma: new Proxy(actual.prisma, {
            get: (target, name, receiver) =>
                name === "userModelKey" ? rows : Reflect.get(target, name, receiver)
        })
    };
});

vi.mock("@/lib/polar/usage", () => ({
    routeRecord: () => ({ keyId: null, fellBack: null }),
    polarLimitReached: async () => null
}));

vi.mock("@/lib/polar/provider-windows", () => ({
    WINDOW_PROVIDERS: [],
    providerWindows: async () => new Map()
}));

function catalogue(provider: string, modelId: string, cost: number, reasoning = false) {
    return {
        slug: `${provider}/${modelId}`,
        provider,
        modelId,
        name: modelId,
        contextTokens: 100_000,
        outputTokens: 16_384,
        effortRungs: [],
        reasoning,
        attachment: false,
        costInput: cost,
        costOutput: cost,
        inputModalities: ["text"],
        releaseDate: null
    };
}

vi.mock("@/lib/agents/model-catalog", () => ({
    // The catalogue lists only paid OpenRouter models: the free ones come
    // from OpenRouter's own live list.
    listCatalogModels: async () => [
        catalogue("openrouter", "qwen/qwen3-coder-next", 0.2),
        catalogue("openrouter", "openai/gpt-mini", 0.3)
    ]
}));

const models = await import("@/lib/polar/models");
const { automaticChoice } = await import("@/lib/polar/shared");
const { PLAIN_TURN } = await import("@/lib/polar/automatic");
const { resetRouteHealth } = await import("@/lib/polar/router/health");
const lookups = await import("@/lib/polar/openrouter-free");

function refusal(status: number, body: unknown) {
    return Object.assign(new Error("refused"), { statusCode: status, responseBody: JSON.stringify(body) });
}

const looked: string[] = [];
lookups.openRouterLookup.fetch = async (url: string) => {
    looked.push(url);
    if (url.endsWith("/key")) {
        return Response.json({ data: { is_free_tier: true, limit_remaining: null } });
    }
    return Response.json({
        data: [
            { id: "openai/gpt-mini", pricing: { prompt: "0.0000003", completion: "0.0000003" }, supported_parameters: ["tools"] },
            { id: "busy/model:free", created: 1_760_000_000, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["tools"], context_length: 100_000 },
            { id: "notools/model:free", created: 1_750_000_000, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["temperature"] },
            { id: "works/model:free", created: 1_740_000_000, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["tools"], context_length: 100_000 }
        ]
    });
};

beforeEach(() => {
    calls.log = [];
    calls.refuse = new Map();
    resetRouteHealth();
    lookups.resetOpenRouterLookups();
});

describe("an OpenRouter key without credits", () => {
    it("answers with a free model from OpenRouter's live list, never asking a paid one", async () => {
        calls.refuse.set(
            "openrouter/busy/model:free",
            refusal(429, { error: { message: "busy/model:free is temporarily rate-limited upstream.", code: 429, metadata: { provider_name: "X" } } })
        );
        const resolved = await models.resolvePolarModel("no-credit-1", automaticChoice("fast"), PLAIN_TURN);
        if (typeof resolved === "string") throw new Error(resolved);
        const answer = await generateText({ model: resolved.model, maxRetries: 0, prompt: "hola" });
        expect(answer.text).toBe("works/model:free answered");
        const asked = calls.log.map((entry) => entry.model);
        expect(asked).not.toContain("qwen/qwen3-coder-next");
        expect(asked).not.toContain("openai/gpt-mini");
        expect(asked).not.toContain("notools/model:free");
        expect(asked.every((model) => model.endsWith(":free"))).toBe(true);
        expect(looked.some((url) => url.includes("supported_parameters=tools"))).toBe(true);
    });
});

describe("OpenRouter's answers, read", () => {
    it("tells a key that cannot pay", () => {
        expect(lookups.keyCannotPay({ data: { is_free_tier: true } })).toBe(true);
        expect(lookups.keyCannotPay({ data: { is_free_tier: false, limit_remaining: 0 } })).toBe(true);
        expect(lookups.keyCannotPay({ data: { is_free_tier: false, limit_remaining: 4.2 } })).toBe(false);
        expect(lookups.keyCannotPay({ nope: 1 })).toBeNull();
    });
});
