/**
 * What a repository's model picker offers: every source the person connected
 * (keys, the Claude and ChatGPT plans, a machine), the model each choice stores,
 * and what a run can reach: keys are handed over, plans and computers are called
 * through the instance's own model API, and what cannot work (a machine's own
 * sign-in, no public address for GitHub's runners, no Polar access) is marked
 * unusable with the reason, never offered and then failed.
 */

import { repoSlugKey, unavailableFor } from "@/lib/agents/repo-model";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { codeSourcesFor, polarSourcesFor } from "@/lib/polar/agents/code-sources";

const state = vi.hoisted(() => ({
    catalogue: [] as unknown[],
    problems: [] as unknown[],
    polarAllowed: true,
    address: "https://polaris.example" as string | null
}));

vi.mock("@/lib/agents/agent-readiness", () => ({ agentOptionsFor: async () => [] }));
vi.mock("@/lib/polar/agents/composer-agents", () => ({
    codeComposerFor: async () => {
        const { codeSourcesFor: build } = await import("@/lib/polar/agents/code-sources");
        return {
            sources: build(
                [
                    {
                        key: "claude:plan",
                        cli: "claude",
                        readiness: "ready",
                        accountId: "plan-1",
                        account: "me@example.test",
                        mine: true,
                        machine: false,
                        apiKey: false,
                        env: "CLAUDE_CODE_OAUTH_TOKEN"
                    },
                    {
                        key: "codex:plan",
                        cli: "codex",
                        readiness: "ready",
                        accountId: "plan-2",
                        account: "team@example.test",
                        mine: true,
                        machine: false,
                        apiKey: false,
                        env: "CODEX_CHATGPT_AUTH"
                    },
                    {
                        key: "claude:machine",
                        cli: "claude",
                        readiness: "ready",
                        accountId: null,
                        account: null,
                        mine: null,
                        machine: true,
                        apiKey: false
                    }
                ],
                [
                    { provider: "anthropic", model: "claude-opus-4-1", name: "Claude Opus 4.1" },
                    { provider: "openai", model: "gpt-fixture-1", name: "GPT Fixture 1" }
                ]
            ),
            personas: [],
            polarPolicy: { models: [], modelPolicy: "preferred" },
            problems: state.problems
        };
    }
}));
// The real module reaches the session and the auth stack; what it contributes here
// is which providers are answered by a plan or a computer rather than by a key.
vi.mock("@/lib/polar/models", () => ({
    onComputer: (provider: string) =>
        ["claude-subscription", "chatgpt-plan", "computer-models", "server-models"].includes(provider),
    polarCatalogue: async () => state.catalogue,
    subscriptionModelFor: (model: string, catalogue: { provider: string; models: { model: string }[] }[]) => {
        const family = /opus|sonnet|haiku/i.exec(model)?.[0]?.toLowerCase();
        return catalogue.find((entry) => entry.provider === "claude-subscription")?.models.find((entry) => entry.model === family) ?? null;
    }
}));
vi.mock("@/lib/polar/access", () => ({ polarAccessFor: async () => ({ use: state.polarAllowed }) }));
vi.mock("@/lib/domain-service", () => ({ publicAppUrl: async () => state.address }));
vi.mock("@/lib/agents/model-catalog", () => ({
    listCatalogModels: async () => [
        { slug: "openrouter/anthropic/claude-opus", name: "Claude Opus", effortRungs: ["low", "medium", "high"] },
        { slug: "groq/fixture-small", name: "Fixture Small", effortRungs: [] }
    ]
}));

import { refusalFor, repoModelChoices, routeFor } from "@/lib/agents/repo-model-service";

beforeEach(() => {
    state.problems = [];
    state.polarAllowed = true;
    state.address = "https://polaris.example";
    state.catalogue = [
        {
            provider: "openrouter",
            name: "OpenRouter",
            payers: ["own"],
            models: [{ provider: "openrouter", model: "anthropic/claude-opus", name: "Claude Opus" }]
        },
        {
            provider: "groq",
            name: "Groq",
            payers: ["instance"],
            typedModels: true,
            models: [{ provider: "groq", model: "fixture-small", name: "Fixture Small" }]
        },
        {
            provider: "chatgpt-plan",
            name: "ChatGPT plan",
            payers: ["own"],
            models: [{ provider: "chatgpt-plan", model: "fixture-astra", name: "GPT Fixture Astra" }]
        },
        {
            provider: "claude-subscription",
            name: "Claude plan",
            payers: ["own"],
            models: [{ provider: "claude-subscription", model: "opus", name: "Opus" }]
        },
        {
            provider: "computer-models",
            name: "Your computers",
            payers: ["own"],
            models: [{ provider: "computer-models", model: "qwen3:8b", name: "Qwen3 8B" }]
        }
    ];
});

describe("which sources a repository run can use", () => {
    it("sends plans and computers through the instance, refuses a machine's own sign-in, and hands API keys over", () => {
        const sources = [
            ...codeSourcesFor(
                [
                    {
                        key: "a",
                        cli: "codex",
                        readiness: "ready",
                        accountId: "x",
                        account: null,
                        mine: true,
                        machine: false,
                        apiKey: false,
                        env: "CODEX_CHATGPT_AUTH"
                    },
                    {
                        key: "b",
                        cli: "claude",
                        readiness: "ready",
                        accountId: "y",
                        account: null,
                        mine: true,
                        machine: false,
                        apiKey: true,
                        env: "ANTHROPIC_API_KEY"
                    },
                    {
                        key: "c",
                        cli: "claude",
                        readiness: "ready",
                        accountId: null,
                        account: null,
                        mine: null,
                        machine: true,
                        apiKey: false
                    }
                ],
                [{ provider: "anthropic", model: "claude-opus-4-1", name: "Claude Opus 4.1" }]
            ),
            ...polarSourcesFor(
                [
                    {
                        provider: "openrouter",
                        name: "OpenRouter",
                        payers: ["own"],
                        models: [{ provider: "openrouter", model: "x", name: "X" }]
                    },
                    {
                        provider: "chatgpt-plan",
                        name: "ChatGPT plan",
                        payers: ["own"],
                        models: [{ provider: "chatgpt-plan", model: "y", name: "Y" }]
                    }
                ],
                []
            )
        ];
        const verdicts = Object.fromEntries(sources.map((source) => [source.key, refusalFor(source)]));
        expect(verdicts["account:x"]).toBeNull();
        expect(verdicts["account:y"]).toBeNull();
        expect(verdicts["machine:claude"]).toBe("machine");
        expect(verdicts["polar:openrouter"]).toBeNull();
        expect(verdicts["polar:chatgpt-plan"]).toBeNull();
        expect(sources.map((source) => [source.key, routeFor(source)])).toEqual(
            expect.arrayContaining([
                ["account:x", "instance"],
                ["account:y", "key"],
                ["polar:chatgpt-plan", "instance"]
            ])
        );
    });
});

describe("the model choices", () => {
    it("lists every source, serves plans and computers through the instance, and stores a provider/model for each key model", async () => {
        const choices = await repoModelChoices("user-1");
        const keys = choices.sources.map((source) => source.key);
        expect(keys).toEqual(
            expect.arrayContaining([
                "account:plan-1",
                "account:plan-2",
                "machine:claude",
                "polar:openrouter",
                "polar:groq",
                "polar:chatgpt-plan",
                "polar:claude-subscription",
                "polar:computer-models"
            ])
        );
        // Only a machine's own sign-in is out; a plan on the Accounts screen that
        // none of the instance's models match says so.
        expect(choices.unavailable).toEqual({
            "account:plan-2": "plan",
            "machine:claude": "machine"
        });
        expect([...choices.viaInstance].sort()).toEqual(
            ["account:plan-1", "polar:chatgpt-plan", "polar:claude-subscription", "polar:computer-models"].sort()
        );
        expect(choices.publicAddress).toBe(true);
        expect(choices.slugs[repoSlugKey("polar:chatgpt-plan", "fixture-astra")]).toBe("polaris/chatgpt-plan/fixture-astra");
        expect(choices.slugs[repoSlugKey("polar:computer-models", "qwen3:8b")]).toBe("polaris/computer-models/qwen3_3A8b");
        expect(choices.names["polaris/chatgpt-plan/fixture-astra"]).toBe("GPT Fixture Astra");
        // The Claude plan signed in under Accounts lands on the plan's family model.
        expect(choices.slugs[repoSlugKey("account:plan-1", "claude-opus-4-1")]).toBe("polaris/claude-subscription/opus");
        expect(Object.keys(choices.slugs).filter((key) => /machine/.test(key))).toEqual([]);
        expect(choices.slugs[repoSlugKey("polar:openrouter", "anthropic/claude-opus")]).toBe(
            "openrouter/anthropic/claude-opus"
        );
        expect(choices.slugs[repoSlugKey("polar:groq", "fixture-small")]).toBe("groq/fixture-small");
    });

    it("greys the instance's sources on GitHub's runners only while it has no public address", async () => {
        state.address = null;
        const choices = await repoModelChoices("user-1");
        expect(choices.publicAddress).toBe(false);
        expect(unavailableFor(choices, "actions")["polar:chatgpt-plan"]).toBe("address");
        expect(unavailableFor(choices, "actions")["polar:openrouter"]).toBeUndefined();
        expect(unavailableFor(choices, "runners")["polar:chatgpt-plan"]).toBeUndefined();
        expect(unavailableFor(choices, "server")["polar:computer-models"]).toBeUndefined();
    });

    it("says so when the account may not use Polar, which the instance's API needs", async () => {
        state.polarAllowed = false;
        const choices = await repoModelChoices("user-1");
        expect(choices.unavailable["polar:chatgpt-plan"]).toBe("polar");
        expect(choices.viaInstance).toEqual([]);
        expect(choices.slugs[repoSlugKey("polar:openrouter", "anthropic/claude-opus")]).toBeDefined();
    });
    it("reads a model's name and effort steps from the catalog, and takes typed ids where the provider does", async () => {
        const choices = await repoModelChoices("user-1");
        expect(choices.names["openrouter/anthropic/claude-opus"]).toBe("Claude Opus");
        expect(choices.efforts["openrouter/anthropic/claude-opus"]).toEqual(["low", "medium", "high"]);
        // A model with no steps has no effort control to offer.
        expect(choices.efforts["groq/fixture-small"]).toBeUndefined();
        expect(choices.prefixes["polar:groq"]).toBe("groq");
        expect(choices.prefixes["polar:openrouter"]).toBeUndefined();
    });

    it("says which source could not be read instead of dropping it", async () => {
        state.problems = [{ source: "chatgpt-plan", reason: "failed" }];
        const choices = await repoModelChoices("user-1");
        expect(choices.problems).toEqual([{ source: "chatgpt-plan", reason: "failed" }]);
    });
});
