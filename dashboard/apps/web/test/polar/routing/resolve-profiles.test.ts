/**
 * Resolving a routed model with profiles, through the real resolver, plan and
 * router (the providers' clients are fakes): a profile that keeps to its list
 * asks only its models, in its order; `auto:<name>` for a profile nobody has
 * is refused; a call with images or tools is never planned on a model that
 * cannot take it; a conversation's sticky model goes first; and the call is
 * recorded for the person it is for.
 */

import { generateText } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PolarRouting } from "@/lib/polar/routing";

const calls = vi.hoisted(() => ({
    log: [] as string[],
    refuse: new Set<string>(),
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
                    throw Object.assign(new Error("busy"), {
                        statusCode: 529,
                        responseBody: JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } })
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
const { automaticChoice } = await import("@/lib/polar/shared");
const { PLAIN_TURN } = await import("@/lib/polar/automatic");
const { POLAR_ROUTING_DEFAULTS } = await import("@/lib/polar/routing");
const { resetRouteHealth } = await import("@/lib/polar/router/health");
const sticky = await import("@/lib/polar/router/sticky");
const outcomes = await import("@/lib/polar/router/outcomes");

const USER = "0190a3c2-7a3e-7000-8000-0000000000aa";
const target = (model: string) => ({ provider: "groq", model, reasoning: "inherit" as const, keyId: null });

/** A routing whose second profile, "Night", keeps to gamma then beta, as listed. */
function routing(patch: Partial<PolarRouting["profiles"][number]> = {}): PolarRouting {
    return {
        ...POLAR_ROUTING_DEFAULTS,
        profiles: [
            { id: "default", name: "", strategy: "balanced", pool: "automatic", fallbacks: [] },
            { id: "p-night", name: "Night", strategy: "custom", pool: "chain", fallbacks: [target("gamma"), target("beta")], ...patch }
        ],
        activeProfile: "default"
    };
}

const choice = (model: string) => ({ ...automaticChoice("fast"), model });

beforeEach(() => {
    calls.log = [];
    calls.refuse = new Set();
    calls.routing = routing();
    resetRouteHealth();
    sticky.resetSticky();
    outcomes.resetRouteOutcomes();
});

describe("a profile that keeps to its list", () => {
    it("asks only its models, in the order written, falling back down the list", async () => {
        calls.refuse.add("groq/gamma");
        const resolved = await models.resolvePolarModel(USER, choice("auto:night"), PLAIN_TURN);
        if (typeof resolved === "string") throw new Error(resolved);
        expect(resolved.routed?.steps.map((step) => step.modelId)).toEqual(["gamma", "beta"]);
        const answer = await generateText({ model: resolved.model, maxRetries: 0, prompt: "hi" });
        expect(answer.text).toBe("beta answered");
        expect(calls.log.filter((entry) => entry !== "groq/gamma")).toEqual(["groq/beta"]);
        // Recorded for the person: the refusal and the answer.
        expect(outcomes.bufferedOutcomes().map((row) => [row.userId, row.model, row.kind])).toEqual([
            [USER, "gamma", "busy"],
            [USER, "beta", "ok"]
        ]);
    });

    it("refuses a profile nobody has", async () => {
        expect(await models.resolvePolarModel(USER, choice("auto:ghost"), PLAIN_TURN)).toBe("unknown_profile");
    });

    it("puts the conversation's sticky model first, and tells it nothing when it answered before", async () => {
        sticky.noteSticky(USER, "thread:x", { provider: "groq", model: "beta" });
        const resolved = await models.resolvePolarModel(USER, choice("auto:night"), PLAIN_TURN, undefined, {
            ask: { conversation: "thread:x" }
        });
        if (typeof resolved === "string") throw new Error(resolved);
        expect(resolved.option.model).toBe("beta");
        expect(resolved.routed?.context).toMatchObject({ userId: USER, conversation: "thread:x", handoff: { model: "beta" } });
    });

    it("never plans a call with images on a model that cannot read them", async () => {
        expect(
            await models.resolvePolarModel(USER, choice("auto:night"), PLAIN_TURN, undefined, {
                ask: { needs: { tools: false, vision: true } }
            })
        ).toBe("no_vision_model");
        // Automatic over every model is held to the same.
        expect(
            await models.resolvePolarModel(USER, choice("auto"), PLAIN_TURN, undefined, { ask: { needs: { tools: false, vision: true } } })
        ).toBe("no_vision_model");
        // And a model picked by hand.
        expect(
            await models.resolvePolarModel(
                USER,
                { kind: "language", provider: "groq", model: "alpha", intelligence: "balanced", payer: null },
                PLAIN_TURN,
                undefined,
                { ask: { needs: { tools: false, vision: true } } }
            )
        ).toBe("no_vision_model");
    });
});

describe("Automatic with a strategy", () => {
    it("routes auto:fast over every model the person can use, then the default profile's list", async () => {
        calls.routing = {
            ...routing(),
            profiles: [
                { id: "default", name: "", strategy: "balanced", pool: "automatic", fallbacks: [target("gamma")] },
                routing().profiles[1]!
            ]
        };
        const resolved = await models.resolvePolarModel(USER, choice("auto:fast"), PLAIN_TURN);
        if (typeof resolved === "string") throw new Error(resolved);
        const planned = resolved.routed?.steps.map((step) => step.modelId) ?? [];
        expect(planned).toContain("gamma");
        expect(new Set(planned)).toEqual(new Set(["alpha", "beta", "gamma"]));
    });
});
