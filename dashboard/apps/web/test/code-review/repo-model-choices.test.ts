/**
 * What a repository's model picker offers: every source the person connected
 * (keys, the Claude and ChatGPT plans, a machine), the model each choice stores,
 * and - because a repository run is handed API keys only - the plans and
 * machines marked as unusable with the reason, never offered and then failed.
 */

import { repoSlugKey } from "@/lib/agents/repo-model";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { codeSourcesFor, polarSourcesFor } from "@/lib/polar/agents/code-sources";

const state = vi.hoisted(() => ({ catalogue: [] as unknown[], problems: [] as unknown[] }));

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
    polarCatalogue: async () => state.catalogue
}));
vi.mock("@/lib/agents/model-catalog", () => ({
    listCatalogModels: async () => [
        { slug: "openrouter/anthropic/claude-opus", name: "Claude Opus", effortRungs: ["low", "medium", "high"] },
        { slug: "groq/fixture-small", name: "Fixture Small", effortRungs: [] }
    ]
}));

import { refusalFor, repoModelChoices } from "@/lib/agents/repo-model-service";

beforeEach(() => {
    state.problems = [];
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
        }
    ];
});

describe("which sources a repository run can use", () => {
    it("refuses plans, machines and servers, and accepts API keys", () => {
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
        expect(verdicts["account:x"]).toBe("plan");
        expect(verdicts["account:y"]).toBeNull();
        expect(verdicts["machine:claude"]).toBe("machine");
        expect(verdicts["polar:openrouter"]).toBeNull();
        expect(verdicts["polar:chatgpt-plan"]).toBe("plan");
    });
});

describe("the model choices", () => {
    it("lists every source, greys the plans with a reason, and stores a provider/model for each key model", async () => {
        const choices = await repoModelChoices("user-1");
        const keys = choices.sources.map((source) => source.key);
        expect(keys).toEqual(
            expect.arrayContaining([
                "account:plan-1",
                "account:plan-2",
                "machine:claude",
                "polar:openrouter",
                "polar:groq",
                "polar:chatgpt-plan"
            ])
        );
        expect(choices.unavailable).toEqual({
            "account:plan-1": "plan",
            "account:plan-2": "plan",
            "machine:claude": "machine",
            "polar:chatgpt-plan": "plan"
        });
        // Nothing a repository cannot run is ever given a model to store.
        expect(Object.keys(choices.slugs).filter((key) => /plan|machine/.test(key))).toEqual([]);
        expect(choices.slugs[repoSlugKey("polar:openrouter", "anthropic/claude-opus")]).toBe(
            "openrouter/anthropic/claude-opus"
        );
        expect(choices.slugs[repoSlugKey("polar:groq", "fixture-small")]).toBe("groq/fixture-small");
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
