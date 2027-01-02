/**
 * Model groups: the pickers list a group, a call on it resolves to a member,
 * a refused member is passed over and remembered, rotation spreads runs, and a
 * group at its monthly limit asks nothing.
 *
 * The providers' clients are replaced by fakes, so the whole way from the
 * catalog to the router's answer is the real code.
 */

import { generateText } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

const GROUP_ID = "11111111-1111-4111-8111-111111111111";

const state = vi.hoisted(() => ({
    log: [] as string[],
    refuse: new Map<string, unknown>(),
    spent: 0,
    mode: "fallback",
    monthlyUsd: null as number | null
}));

vi.mock("@ai-sdk/openai-compatible", () => ({
    createOpenAICompatible:
        ({ name }: { name: string }) =>
        (modelId: string) => {
            const answer = async () => {
                state.log.push(name);
                const refusal = state.refuse.get(name);
                if (refusal) throw refusal;
                return {
                    content: [{ type: "text", text: name }],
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

vi.mock("@/lib/polar/company/limits", async (original) => ({
    ...(await original<typeof import("@/lib/polar/company/limits")>()),
    limitStates: async () => [],
    countSpend: async () => undefined
}));

vi.mock("@/lib/polar/access", () => ({
    polarAccessFor: async () => ({ use: true, spend: false, servers: false }),
    polarKeySources: async () =>
        new Map([
            ["groq", "own"],
            ["cerebras", "own"]
        ]),
    polarCredentialFor: async () => null,
    polarCredentialsFor: async (_user: string, provider: string) => [
        { provider, secret: `${provider}-key`, source: "own", keyId: `${provider}-row` }
    ]
}));

vi.mock("@polaris/db", async (original) => {
    const actual = await original<typeof import("@polaris/db")>();
    const row = () => ({
        id: GROUP_ID,
        name: "Spare keys",
        mode: state.mode,
        members: [
            { provider: "groq", model: "llama", reasoning: "inherit", keyId: null },
            { provider: "cerebras", model: "qwen", reasoning: "inherit", keyId: null }
        ],
        monthlyUsd: state.monthlyUsd,
        monthlyTokens: null
    });
    const tables: Record<string, unknown> = {
        polarModelGroup: {
            findFirst: async ({ where }: { where: { id: string; userId: string } }) =>
                where.id === GROUP_ID && where.userId === "owner" ? row() : null,
            findMany: async ({ where }: { where: { userId: string } }) => (where.userId === "owner" ? [row()] : [])
        },
        polarUsage: {
            aggregate: async () => ({ _sum: { costUsd: state.spent, inputTokens: 0, outputTokens: 0 } }),
            findFirst: async () => null
        },
        userModelKey: { updateMany: async () => ({ count: 1 }) },
        setting: { findUnique: async () => null, upsert: async () => ({}) }
    };
    return {
        ...actual,
        prisma: new Proxy(actual.prisma, {
            get: (target, name, receiver) =>
                typeof name === "string" && name in tables ? tables[name] : Reflect.get(target, name, receiver)
        })
    };
});

vi.mock("@/lib/polar/router/store", async () => {
    const { POLAR_ROUTING_DEFAULTS } = await import("@/lib/polar/routing");
    return { polarRouting: async () => POLAR_ROUTING_DEFAULTS };
});

vi.mock("@/lib/polar/usage", () => ({
    monthStart: () => new Date(0),
    routeRecord: () => ({ keyId: null, fellBack: null }),
    polarLimitReached: async () => null
}));

vi.mock("@/lib/polar/provider-windows", () => ({
    WINDOW_PROVIDERS: [],
    providerWindows: async () => new Map()
}));

vi.mock("@/lib/agents/model-catalog", () => ({
    listCatalogModels: async () =>
        [
            ["groq", "llama"],
            ["cerebras", "qwen"]
        ].map(([provider, modelId]) => ({
            slug: `${provider}/${modelId}`,
            provider,
            modelId,
            name: modelId,
            contextTokens: 100_000,
            outputTokens: 8_000,
            effortRungs: [],
            reasoning: false,
            attachment: false,
            costInput: 1,
            costOutput: 1,
            inputModalities: ["text"],
            releaseDate: null
        }))
}));

const models = await import("@/lib/polar/models");
const { resetRouteHealth } = await import("@/lib/polar/router/health");
const { resetTurns } = await import("@/lib/polar/router/distribution");
const { routeFor } = await import("@/lib/polar/compat/route-model");
const { POLAR_ROUTING_DEFAULTS } = await import("@/lib/polar/routing");
const { compatModelOf, instanceModelSlug } = await import("@/lib/agents/repo-model");
const groups = await import("@/lib/polar/groups/shared");
const { planPolarTurn } = await import("@/lib/polar/turn-plan");
const { PLAIN_TURN } = await import("@/lib/polar/automatic");
const { polarAccessFor } = await import("@/lib/polar/access");

const picked = {
    kind: "language" as const,
    provider: groups.MODEL_GROUP_PROVIDER,
    model: GROUP_ID,
    intelligence: "balanced" as const,
    payer: null
};

const rateLimited = Object.assign(new Error("refused"), {
    statusCode: 429,
    responseBody: JSON.stringify({ error: { message: "Rate limit reached", code: "rate_limit_exceeded" } })
});

/** One call on the group, by `user`: what answered, or the refusal. */
async function ask(user = "owner") {
    const resolved = await models.resolvePolarModel(user, picked);
    if (typeof resolved === "string") return resolved;
    return (await generateText({ model: resolved.model, prompt: "hi", maxRetries: 0 })).text;
}

beforeEach(() => {
    state.log = [];
    state.refuse = new Map();
    state.spent = 0;
    state.mode = "fallback";
    state.monthlyUsd = null;
    resetRouteHealth();
    resetTurns();
});

describe("a model group as a picker choice", () => {
    it("is listed for its owner and a run stored on it resolves to a member", async () => {
        const catalogue = await models.polarCatalogue("owner");
        const listed = catalogue.find((entry) => entry.provider === groups.MODEL_GROUP_PROVIDER);
        expect(listed?.models.map((model) => model.name)).toEqual(["Spare keys"]);

        // What a repository stores, and what its run then asks the model API for.
        const stored = instanceModelSlug(listed!.provider, listed!.models[0]!.model)!;
        const route = routeFor(compatModelOf(stored)!, POLAR_ROUTING_DEFAULTS, catalogue);
        expect(route).toMatchObject({ choice: { provider: "group", model: GROUP_ID } });

        expect(await ask()).toBe("groq");
    });

    it("is nobody else's", async () => {
        expect((await models.polarCatalogue("other")).some((entry) => entry.provider === "group")).toBe(false);
        expect(await ask("other")).toBe("unknown_model");
    });
});

describe("fallback", () => {
    it("moves to the next member on a refusal and passes over it while it cools", async () => {
        state.refuse.set("groq", rateLimited);
        expect(await ask()).toBe("cerebras");
        state.log = [];
        expect(await ask()).toBe("cerebras");
        expect(state.log).toEqual(["cerebras"]);
    });
});

describe("rotation", () => {
    it("starts each run on the next member", async () => {
        state.mode = "rotation";
        expect([await ask(), await ask(), await ask()]).toEqual(["groq", "cerebras", "groq"]);
    });

    it("skips a member that is being refused", async () => {
        state.mode = "rotation";
        state.refuse.set("groq", rateLimited);
        expect([await ask(), await ask(), await ask()]).toEqual(["cerebras", "cerebras", "cerebras"]);
        expect(state.log.filter((name) => name === "groq")).toHaveLength(1);
    });
});

describe("the monthly limit", () => {
    it("asks no model once reached", async () => {
        state.monthlyUsd = 5;
        state.spent = 5;
        expect(await ask()).toBe("group_limit");
        expect(state.log).toEqual([]);
    });

    it("reads usd and tokens apart", () => {
        const caps = { monthlyUsd: 10, monthlyTokens: 100 };
        expect(groups.groupCapReached(caps, { usd: 9.99, tokens: 99 })).toBeNull();
        expect(groups.groupCapReached(caps, { usd: 10, tokens: 0 })).toBe("usd");
        expect(groups.groupCapReached(caps, { usd: 0, tokens: 100 })).toBe("tokens");
    });

    it("cannot be got round by putting a group inside a group", () => {
        const member = { provider: "group", model: GROUP_ID, reasoning: "inherit", keyId: null };
        expect(groups.groupMembersSchema.safeParse([member]).success).toBe(false);
    });
});

describe("a chat turn on a group", () => {
    it("adds nothing outside the group and marks its usage", async () => {
        const planned = await planPolarTurn("owner", picked, PLAIN_TURN, await polarAccessFor("owner"));
        if (typeof planned === "string") throw new Error(planned);
        expect(planned.resolved.routed?.steps.map((step) => [step.provider, step.groupId])).toEqual([
            ["groq", GROUP_ID],
            ["cerebras", GROUP_ID]
        ]);
    });
});
