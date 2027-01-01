/**
 * The one place every model call is planned holds it to the company rules and
 * limits: a pick, a typed id, Automatic and the fallbacks alike.
 */

import type { Policy } from "@/lib/polar/company/rules";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    [key: string]: unknown;
}

const state = {
    company: undefined as Policy | undefined,
    source: "instance" as "own" | "instance",
    /** The organization that owns the key in use, when one does. */
    orgId: undefined as string | undefined,
    limits: [] as Row[],
    counters: [] as Row[]
};

const same = (row: Row, key: Row) =>
    row.limitId === key.limitId &&
    row.userId === key.userId &&
    (row.periodStart as Date).getTime() === (key.periodStart as Date).getTime();

vi.unmock("@/lib/polar/company/limits");
vi.mock("@/lib/polar/company/db", () => ({
    companyDb: () => ({
        polarSpendLimit: { findMany: async () => state.limits },
        polarSpendCounter: {
            findMany: async ({ where }: { where: { OR: Row[] } }) =>
                state.counters.filter((row) => where.OR.some((key) => same(row, key))),
            createMany: async ({ data }: { data: Row[] }) => {
                for (const key of data) {
                    if (!state.counters.some((row) => same(row, key))) {
                        state.counters.push({ ...key, used: 0, unpriced: 0, raised: 0 });
                    }
                }
                return { count: data.length };
            },
            updateMany: async ({ where, data }: { where: Row; data: Record<string, { increment: number }> }) => {
                for (const row of state.counters.filter((entry) => same(entry, where))) {
                    for (const [field, value] of Object.entries(data)) {
                        row[field] = (row[field] as number) + value.increment;
                    }
                }
                return { count: 1 };
            }
        }
    })
}));
vi.mock("@polaris/db", async (original) => {
    const real = await original<{ prisma: object }>();
    const userModelKey = {
        findUnique: async ({ where }: { where: { id: string } }) => ({ orgId: where.id === "org-key" ? "org-1" : null })
    };
    return {
        ...real,
        prisma: new Proxy(real.prisma, {
            get: (target, name) => (name === "userModelKey" ? userModelKey : Reflect.get(target, name))
        })
    };
});
vi.mock("@/lib/polar/company/load", () => ({
    membershipOf: async () => ({ userId: "u1", orgIds: [], teamIds: [], roleIds: [] }),
    addressedTo: () => [{ scopeType: "everyone" }]
}));
vi.mock("@/lib/polar/access", () => ({
    polarAccessFor: async () => ({ use: true, spend: true, company: state.company }),
    polarKeySources: async () => new Map([["openai", state.source]]),
    polarCredentialFor: async () => ({ provider: "openai", secret: "k", source: state.source, orgId: state.orgId }),
    polarCredentialsFor: async () => [{ provider: "openai", secret: "k", source: state.source, orgId: state.orgId }],
    zenFreeAllowed: async () => false,
    polarKeyOrg: async () => null
}));
vi.mock("@/lib/agents/model-catalog", () => ({
    getCatalogModel: async () => null,
    listCatalogModels: async () =>
        ["small", "big"].map((id) => ({
            slug: `openai/${id}`,
            provider: "openai",
            modelId: id,
            name: id,
            contextTokens: 100_000,
            outputTokens: 10_000,
            effortRungs: [],
            reasoning: true,
            attachment: false,
            costInput: 1,
            costOutput: 2,
            inputModalities: ["text"],
            releaseDate: null
        }))
}));

const models = await import("@/lib/polar/models");
const rules = await import("@/lib/polar/company/rules");
const limits = await import("@/lib/polar/company/limits");
const { automaticChoice } = await import("@/lib/polar/shared");
const { PLAIN_TURN } = await import("@/lib/polar/automatic");

const pick = (model: string) => ({ kind: "language" as const, provider: "openai", model, intelligence: "max" as const });
const only = (model: string): Policy => ({
    providers: [{ provider: "openai", models: [model] }],
    features: null,
    agents: null,
    maxEffort: "balanced"
});
const resolve = (model: string) => models.resolvePolarModel("u1", pick(model), PLAIN_TURN);
const limit = (amount: number): Row => ({
    id: "l1",
    scopeType: "everyone",
    scopeId: "0",
    orgId: null,
    provider: "",
    model: "",
    metric: "tokens",
    period: "day",
    amount
});

beforeEach(() => {
    state.company = undefined;
    state.source = "instance";
    state.orgId = undefined;
    state.limits = [];
    state.counters = [];
});

describe("models under the company rules", () => {
    it("answers as before with no rule", async () => {
        const got = await resolve("big");
        expect(typeof got === "string" ? got : got.option.model).toBe("big");
    });

    it("refuses a model the rules leave out, picked or typed by hand", async () => {
        state.company = only("small");
        expect(await resolve("big")).toBe("model_not_allowed");
        expect(await resolve("typed-by-hand")).toBe("model_not_allowed");
    });

    it("lists and routes Automatic to allowed models only", async () => {
        state.company = only("small");
        const listed = await models.polarModelOptions("u1");
        expect(listed.flatMap((entry) => entry.models.map((model) => model.model))).toEqual(["small"]);
        const got = await models.resolvePolarModel("u1", automaticChoice("deep"), PLAIN_TURN);
        expect(typeof got === "string" ? got : got.option.model).toBe("small");
    });

    it("adds a model the company trained where the provider takes a typed id", async () => {
        state.company = only("ft:our-own");
        const got = await resolve("ft:our-own");
        expect(typeof got === "string" ? got : got.option.model).toBe("ft:our-own");
    });

    it("holds the thinking to the most allowed", async () => {
        state.company = only("small");
        const got = await resolve("small");
        if (typeof got === "string") throw new Error(got);
        expect(models.reasoningFor("max", got.option)).toBe("medium");
        expect(rules.capRouteReasoning("xhigh", "fast")).toBe("low");
        expect(rules.capRouteReasoning("off", "fast")).toBe("off");
    });
});

describe("spending limits", () => {
    const call = { provider: "openai", model: "small", costUsd: null, payer: "instance" as const };

    it("refuses once the counter is full, and lets a person's own key on", async () => {
        state.limits = [limit(100)];
        await limits.countSpend("u1", { ...call, tokens: 100 });
        expect(await resolve("small")).toBe("spend_limit");
        state.source = "own";
        expect(typeof (await resolve("small"))).not.toBe("string");
    });

    it("holds an organization's key to its limits, and nobody else's organization", async () => {
        state.limits = [{ ...limit(100), orgId: "org-1" }];
        const own = { ...call, payer: "own" as const };
        await limits.countSpend("u1", { ...own, keyId: "my-key", tokens: 500 });
        expect((await limits.limitStates("u1"))[0]).toMatchObject({ used: 0 });
        await limits.countSpend("u1", { ...own, keyId: "org-key", tokens: 100 });
        state.source = "own";
        state.orgId = "org-1";
        expect(await resolve("small")).toBe("spend_limit");
        state.orgId = "org-2";
        expect(typeof (await resolve("small"))).not.toBe("string");
    });

    it("loses no call when many end at once", async () => {
        state.limits = [limit(1_000)];
        await Promise.all(Array.from({ length: 50 }, () => limits.countSpend("u1", { ...call, tokens: 3 })));
        expect((await limits.limitStates("u1"))[0]).toMatchObject({ used: 150, amount: 1_000 });
        expect(state.counters).toHaveLength(1);
    });

    it("counts tokens with no price apart from a money limit", async () => {
        state.limits = [{ ...limit(5), metric: "usd" }];
        await limits.countSpend("u1", { ...call, tokens: 40 });
        expect((await limits.limitStates("u1"))[0]).toMatchObject({ used: 0, unpriced: 40 });
    });
});
