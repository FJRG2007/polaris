/**
 * The model picked is the model used. A model picked by hand in a Polar Code
 * session is asked alone - no fallback list, no free stand-in - because its
 * transcript cannot show that another model answered; a Venice pick answered
 * by another provider's model read as Venice (BUG-0309). Where the reader can
 * see the stand-in (the Polar panel labels it), a picked model that is cooling
 * from an earlier refusal is still asked before any model nobody picked, and
 * a stand-in's own failure is named as the stand-in's, never the pick's.
 */

import { generateText } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PolarRouting } from "@/lib/polar/routing";

const calls = vi.hoisted(() => ({
    log: [] as string[],
    refuse: new Set<string>(),
    /** What a refused model says: out of credit (the whole key), or that it does not serve this model. */
    refuseAs: "credit" as "credit" | "model",
    routing: null as unknown
}));

vi.mock("@/lib/polar/company/limits", async (original) => ({
    ...(await original<typeof import("@/lib/polar/company/limits")>()),
    limitStates: async () => [],
    countSpend: async () => undefined
}));
vi.mock("@ai-sdk/openai-compatible", () => ({
    createOpenAICompatible:
        ({ name }: { name: string }) =>
        (modelId: string) => {
            const answer = async () => {
                calls.log.push(`${name}/${modelId}`);
                if (calls.refuse.has(`${name}/${modelId}`)) {
                    if (calls.refuseAs === "model") {
                        throw Object.assign(new Error("not served"), {
                            statusCode: 400,
                            responseBody: JSON.stringify({ error: { message: `The model \`${modelId}\` does not support chat completions`, type: "invalid_request_error" } })
                        });
                    }
                    throw Object.assign(new Error("no credit"), {
                        statusCode: 402,
                        responseBody: JSON.stringify({ error: "Insufficient USD or Diem balance to complete request." })
                    });
                }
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
            return { specificationVersion: "v4", provider: `${name}.chat`, modelId, supportedUrls: {}, doGenerate: answer, doStream: answer };
        }
}));

vi.mock("@/lib/polar/access", () => ({
    polarAccessFor: async () => ({ use: true, spend: false }),
    polarKeySources: async () => new Map([["groq", "own"]]),
    polarCredentialFor: async (_user: string, provider: string) => ({ provider, secret: "k", source: "own", keyId: undefined }),
    polarCredentialsFor: async (_user: string, provider: string) => [{ provider, secret: "k", source: "own" }],
    zenFreeAllowed: async () => false
}));

vi.mock("@polaris/db", async (original) => {
    const actual = await original<typeof import("@polaris/db")>();
    const quiet = {
        updateMany: async () => ({ count: 1 }),
        findFirst: async () => null,
        createMany: async () => ({ count: 0 }),
        deleteMany: async () => ({ count: 0 }),
        groupBy: async () => [],
        findMany: async () => []
    };
    return {
        ...actual,
        prisma: new Proxy(actual.prisma, {
            get: (target, name, receiver) =>
                ["userModelKey", "polarUsage", "polarRouteOutcome", "polarRouteStat", "polarCooldown"].includes(String(name))
                    ? quiet
                    : Reflect.get(target, name, receiver)
        })
    };
});

vi.mock("@/lib/polar/router/store", () => ({ polarRouting: async () => calls.routing }));
vi.mock("@/lib/polar/cooldown-store", () => ({ hydrateCooldowns: async () => undefined, persistCooldown: () => undefined }));
vi.mock("@/lib/polar/usage", () => ({
    routeRecord: () => ({ keyId: null, fellBack: null }),
    polarLimitReached: async () => null
}));
vi.mock("@/lib/polar/provider-windows", () => ({ WINDOW_PROVIDERS: [], providerWindows: async () => new Map() }));

function catalogue(modelId: string, inputs: string[] = ["text"]) {
    return {
        slug: `groq/${modelId}`,
        provider: "groq",
        modelId,
        name: modelId,
        contextTokens: 100_000,
        outputTokens: 8_192,
        effortRungs: [],
        reasoning: false,
        attachment: inputs.includes("image"),
        costInput: 0.1,
        costOutput: 0.1,
        inputModalities: inputs,
        releaseDate: null
    };
}

vi.mock("@/lib/agents/model-catalog", () => ({
    listCatalogModels: async () => [catalogue("alpha"), catalogue("beta"), catalogue("gamma")],
    latestCatalogModels: async () => []
}));
vi.mock("@/lib/agents/agent-providers", async (original) => {
    const actual = await original<typeof import("@/lib/agents/agent-providers")>();
    return {
        ...actual,
        modelProviders: () => [{ slug: "groq", modelPrefix: "groq" }]
    };
});

const models = await import("@/lib/polar/models");
const { PLAIN_TURN } = await import("@/lib/polar/automatic");
const { POLAR_ROUTING_DEFAULTS } = await import("@/lib/polar/routing");
const { resetRouteHealth } = await import("@/lib/polar/router/health");
const { routeMiddleware } = await import("@/lib/polar/router/chain");
const { exactPick } = await import("@/lib/polar/compat/run");
const { classifyProviderFailure } = await import("@/lib/polar/provider-failure");

const USER = "0190a3c2-7a3e-7000-8000-0000000000ab";
const picked = { kind: "language" as const, provider: "groq", model: "alpha", intelligence: "balanced" as const, payer: null };

beforeEach(() => {
    calls.log = [];
    calls.refuse = new Set();
    calls.refuseAs = "credit";
    calls.routing = {
        ...POLAR_ROUTING_DEFAULTS,
        pinnedFallsBack: true,
        profiles: [
            {
                id: "default",
                name: "",
                strategy: "balanced",
                pool: "automatic",
                fallbacks: [{ provider: "groq", model: "beta", reasoning: "inherit", keyId: null }]
            }
        ],
        activeProfile: "default"
    } satisfies PolarRouting;
    resetRouteHealth();
});

describe("a model picked by hand", () => {
    it("is the only model planned while picked models are kept to themselves", async () => {
        calls.routing = { ...(calls.routing as PolarRouting), pinnedFallsBack: false };
        const kept = await models.resolvePolarModel(USER, picked, PLAIN_TURN);
        if (typeof kept === "string") throw new Error(kept);
        expect(kept.routed?.steps.map((step) => step.modelId)).toEqual(["alpha"]);
    });

    it("ends on its own refusal, with nothing asked after it", async () => {
        calls.routing = { ...(calls.routing as PolarRouting), pinnedFallsBack: false };
        calls.refuse.add("groq/alpha");
        const kept = await models.resolvePolarModel(USER, picked, PLAIN_TURN);
        if (typeof kept === "string") throw new Error(kept);
        const failed = await generateText({ model: kept.model, maxRetries: 0, prompt: "hi" }).catch((error: unknown) => error);
        expect(classifyProviderFailure(failed).kind).toBe("credit");
        expect(calls.log).toEqual(["groq/alpha"]);
    });

    it("walks the fallback list once the person lets picked models fall back", async () => {
        // Refused as a model the provider does not serve: a credit refusal would cool the whole key,
        // and the fallback here is on that same key.
        calls.refuse.add("groq/alpha");
        calls.refuseAs = "model";
        const open = await models.resolvePolarModel(USER, picked, PLAIN_TURN);
        if (typeof open === "string") throw new Error(open);
        expect(open.routed?.steps.map((step) => step.modelId)).toContain("beta");
        const answer = await generateText({ model: open.model, maxRetries: 0, prompt: "hi" });
        expect(answer.text).toBe("beta answered");
        expect(calls.log).toEqual(["groq/alpha", "groq/beta"]);
    });

    it("is kept to itself when the person never chose", () => {
        expect(POLAR_ROUTING_DEFAULTS.pinnedFallsBack).toBe(false);
    });
});

describe("an exact pick", () => {
    it("is the only model planned, even when routing would fall back", async () => {
        const routed = await models.resolvePolarModel(USER, picked, PLAIN_TURN, undefined, { fallBack: true });
        if (typeof routed === "string") throw new Error(routed);
        expect(routed.routed?.steps.map((step) => step.modelId)).toContain("beta");

        const exact = await models.resolvePolarModel(USER, picked, PLAIN_TURN, undefined, { exact: true, fallBack: false });
        if (typeof exact === "string") throw new Error(exact);
        expect(exact.routed?.steps.map((step) => step.modelId)).toEqual(["alpha"]);
    });

    it("ends on the picked model's own refusal instead of another model's answer", async () => {
        calls.refuse.add("groq/alpha");
        const exact = await models.resolvePolarModel(USER, picked, PLAIN_TURN, undefined, { exact: true });
        if (typeof exact === "string") throw new Error(exact);
        const failed = await generateText({ model: exact.model, maxRetries: 0, prompt: "hi" }).catch((error: unknown) => error);
        expect(classifyProviderFailure(failed).kind).toBe("credit");
        expect(calls.log).toEqual(["groq/alpha"]);
        expect(models.failedTurn(exact).option.model).toBe("alpha");
    });

    it("applies to a Polar Code session naming one model, not to routing the caller asked for", () => {
        const direct = { via: "direct" as const, choice: picked };
        expect(exactPick({ sessionId: "s1" }, direct)).toBe(true);
        // An API key's caller reads who answered in the routing headers.
        expect(exactPick({ sessionId: null }, direct)).toBe(false);
        expect(exactPick({ sessionId: "s1" }, { via: "automatic", choice: { ...picked, provider: "auto", model: "auto" } })).toBe(false);
        expect(exactPick({ sessionId: "s1" }, { via: "tier", choice: picked })).toBe(false);
        expect(exactPick({ sessionId: "s1" }, { via: "direct", choice: { ...picked, provider: "fusion", model: "fusion" } })).toBe(false);
    });
});

/** A model for the router alone. */
function fake(modelId: string, answer: () => Promise<unknown>) {
    return {
        specificationVersion: "v4",
        provider: "test.chat",
        modelId,
        supportedUrls: {},
        doGenerate: vi.fn(answer),
        doStream: vi.fn(answer)
    };
}
const stepOf = (model: ReturnType<typeof fake>, provider: string, cooling?: string) => ({
    model: () => model as never,
    modelId: model.modelId,
    provider,
    free: false,
    reasoning: false,
    keyId: `${provider}-key`,
    coolingUntil: cooling ? new Date(Date.now() + 60_000) : null,
    coolingReason: cooling ?? null,
    routeReasoning: "inherit" as const
});
const refusal = (status: number, body: unknown) =>
    Object.assign(new Error("refused"), { statusCode: status, responseBody: JSON.stringify(body) });
const CREDIT = refusal(402, { error: "Insufficient USD or Diem balance to complete request." });
const NOT_CHAT = refusal(400, {
    error: { message: "The model `canopylabs/orpheus-arabic-saudi` does not support chat completions", type: "invalid_request_error" }
});
const BAD_SHAPE = refusal(400, { error: { message: "messages: bad shape", type: "invalid_request_error" } });
const generate = (middleware: ReturnType<typeof routeMiddleware>) =>
    middleware.wrapGenerate!({ doGenerate: vi.fn(), doStream: vi.fn(), params: { prompt: [] } as never, model: {} as never });
const noWait = { sleep: vi.fn(async () => undefined) };

describe("a pick with stand-ins the reader is shown", () => {
    it("still asks the picked model while it cools, before any stand-in", async () => {
        const venice = fake("z-ai-glm-5-3-flash", () => Promise.reject(CREDIT));
        const orpheus = fake("canopylabs/orpheus-arabic-saudi", () => Promise.reject(NOT_CHAT));
        const refused = vi.fn();
        const failed = await generate(
            routeMiddleware([stepOf(venice, "venice", "credit"), stepOf(orpheus, "groq")], { ...noWait, onRefused: refused })
        ).catch((error: unknown) => error);
        expect(venice.doGenerate).toHaveBeenCalled();
        // Venice's own reason is on record first - the one that tells the
        // reader to add credit - and the stand-in's is its own, so the failed
        // turn lists both instead of blaming Venice for Groq's refusal.
        expect(refused.mock.calls).toEqual([
            ["credit", 0],
            ["model", 1]
        ]);
        expect(failed).toBe(NOT_CHAT);
    });

    it("asks a picked model alone even when it cools as not served, so its own answer is the reason", async () => {
        const venice = fake("z-ai-glm-5-3-flash", () => Promise.reject(CREDIT));
        const failed = await generate(routeMiddleware([stepOf(venice, "venice", "model")], noWait)).catch(
            (error: unknown) => error
        );
        expect(venice.doGenerate).toHaveBeenCalled();
        expect(failed).toBe(CREDIT);
    });

    it("reads a model that is not a chat model as a model the provider does not serve", () => {
        expect(classifyProviderFailure(NOT_CHAT)).toEqual({ kind: "model", status: 400 });
    });

    it("names a stand-in's own refusal as the stand-in's when Polar passed its first model over", async () => {
        const first = fake("z-ai-glm-5-3-flash", async () => "never asked");
        const second = fake("llama", () => Promise.reject(BAD_SHAPE));
        const refused = vi.fn();
        const failed = await generate(
            routeMiddleware([stepOf(first, "venice", "credit"), stepOf(second, "groq")], {
                ...noWait,
                firstYields: true,
                onRefused: refused
            })
        ).catch((error: unknown) => error);
        expect(first.doGenerate).not.toHaveBeenCalled();
        expect(failed).toBe(BAD_SHAPE);
        expect(refused).toHaveBeenCalledWith("other", 1);
    });
});
