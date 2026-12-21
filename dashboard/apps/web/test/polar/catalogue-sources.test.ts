/**
 * Every source a person connected is in Polar's one catalog: a provider key,
 * the Claude subscription, a ChatGPT plan, a model on their computer and one on
 * the deployment's servers. The chat picker (`/api/polar/models`), Code's
 * session start and the /v1 gateway all list from it, so none can miss one.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    planModels: [{ id: "gpt-plan", name: "GPT Plan", provider: "openai" }] as { id: string; name: string; provider: string }[],
    planProblem: null as string | null,
    route: { kind: "computer", runnerId: "r1" } as { kind: string; runnerId?: string }
}));

vi.mock("@/lib/api-session", () => ({ apiUser: async () => null }));
vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@polaris/auth", () => ({ resolveGlobalStatements: async () => [] }));
vi.mock("@/lib/marketplace/picks-read", () => ({ withPicks: async (_user: string, options: unknown) => options }));
vi.mock("@/lib/setting-store", () => ({ getSetting: async () => null, setSetting: async () => undefined }));
vi.mock("@/lib/polar/router/store", () => ({ polarRouting: async () => ({ fallbacks: [], pinnedFallsBack: true }) }));
vi.mock("@/lib/agents/model-keys", () => ({
    keySourcesFor: async () => new Map([["openai", "own"]]),
    instanceKeysAreShared: async () => false,
    chatCredentialFor: async () => ({ provider: "openai", source: "own", secret: "sk" }),
    chatCredentialsFor: async () => [{ provider: "openai", source: "own", secret: "sk" }]
}));
vi.mock("@/lib/agents/model-catalog", () => ({
    listCatalogModels: async () => [
        {
            slug: "openai/mini",
            provider: "openai",
            modelId: "mini",
            name: "Mini",
            contextTokens: 100_000,
            outputTokens: 10_000,
            effortRungs: [],
            reasoning: false,
            attachment: false,
            costInput: 1,
            costOutput: 2,
            inputModalities: ["text"],
            releaseDate: null
        }
    ],
    latestCatalogModels: async () => []
}));
vi.mock("@/lib/polar/provider-windows", () => ({ providerWindows: async () => new Map(), WINDOW_PROVIDERS: [] }));
vi.mock("@/lib/polar/claude-subscription/route", () => ({ subscriptionRouteFor: async () => state.route }));
vi.mock("@/lib/agents/plan-models", () => ({
    chatgptPlanAccountListings: async () => [
        { account: { id: "plan-1", name: "Work", planType: "team", label: "ChatGPT Team - Work" }, models: state.planModels, problem: state.planProblem }
    ]
}));
vi.mock("@/lib/polar/local-models/catalogue", async (actual) => ({
    ...(await actual<typeof import("@/lib/polar/local-models/catalogue")>()),
    localModelRunners: async () => [
        {
            id: "r1",
            name: "Desk",
            capabilities: {
                features: ["local-models"],
                localModels: [{ server: "ollama", host: "loopback", models: [{ id: "llama3" }] }]
            }
        }
    ]
}));
vi.mock("@/lib/polar/local-models/runtime", () => ({
    pickerEntries: async () => [{ engine: { id: "e1", serverName: "Rack" }, tags: ["qwen"], info: {} }]
}));

vi.mock("@/lib/polar/access", async (actual) => ({
    ...(await actual<typeof import("@/lib/polar/access")>()),
    polarCaller: async () => ({ id: "user-1", isAdmin: false }),
    polarAccessFor: async () => ({ use: true, spend: false, web: true, connectors: false, zenStandInEveryone: false, servers: true })
}));
vi.mock("@/lib/polar/tools", () => ({ polarTools: async () => ({ described: {} }) }));
vi.mock("@/lib/polar/connectors/tools", () => ({ polarConnectorTools: async () => ({ described: {} }) }));
vi.mock("@/lib/polar/voice", () => ({ polarVoiceAvailability: async () => ({}) }));
vi.mock("@/lib/polar/quality/fusion-picker", () => ({ fusionPickerProvider: async () => null }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));

const models = await import("@/lib/polar/models");
const route = await import("@/app/api/polar/models/route");

const ACCESS = { use: true, spend: false, web: true, connectors: false, zenStandInEveryone: false, servers: true } as never;

beforeEach(() => {
    state.planModels = [{ id: "gpt-plan", name: "GPT Plan", provider: "openai" }];
    state.planProblem = null;
    state.route = { kind: "computer", runnerId: "r1" };
});

describe("polarCatalogue", () => {
    it("lists a key, the Claude plan, the ChatGPT plan, a computer and a server", async () => {
        const catalogue = await models.polarCatalogue("user-1", ACCESS);
        expect(catalogue.map((entry) => entry.provider)).toEqual([
            "openai",
            "claude-subscription",
            "chatgpt-plan.plan-1",
            "computer-models",
            "server-models"
        ]);
        const plan = catalogue.find((entry) => entry.provider === "chatgpt-plan.plan-1")!;
        expect(plan.name).toBe("ChatGPT Team - Work");
        expect(plan.models.map((model) => model.model)).toEqual(["gpt-plan"]);
        expect(plan.payers).toEqual(["own"]);
    });

    it("leaves a source out when it has nothing, and keeps the others", async () => {
        state.planModels = [];
        state.planProblem = "expired";
        state.route = { kind: "none" };
        const catalogue = await models.polarCatalogue("user-1", { ...(ACCESS as object), servers: false } as never);
        expect(catalogue.map((entry) => entry.provider)).toEqual(["openai", "computer-models"]);
    });

    it("runs a plan or a computer with no key behind it", () => {
        expect(models.onComputer("chatgpt-plan")).toBe(true);
        expect(models.onComputer("chatgpt-plan.plan-1")).toBe(true);
        expect(models.onComputer("claude-subscription")).toBe(true);
        expect(models.onComputer("openai")).toBe(false);
    });
});

describe("GET /api/polar/models", () => {
    it("offers every connected source kind in the chat picker", async () => {
        const body = (await (await route.GET()).json()) as { providers: { provider: string; models: unknown[] }[]; problems: unknown[] };
        expect(body.providers.map((entry) => entry.provider)).toEqual([
            "openai",
            "claude-subscription",
            "chatgpt-plan.plan-1",
            "computer-models",
            "server-models"
        ]);
        expect(body.providers.every((entry) => entry.models.length > 0)).toBe(true);
        expect(body.problems).toEqual([]);
    });

    it("says why a connected ChatGPT plan lists nothing, instead of dropping it silently", async () => {
        state.planModels = [];
        state.planProblem = "expired";
        const body = (await (await route.GET()).json()) as { providers: { provider: string }[]; problems: unknown[] };
        expect(body.providers.map((entry) => entry.provider)).not.toContain("chatgpt-plan.plan-1");
        expect(body.problems).toEqual([{ source: "chatgpt-plan", reason: "expired", account: "ChatGPT Team - Work", accountId: "plan-1" }]);
    });
});
