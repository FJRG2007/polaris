/**
 * The model picker's search: a provider's own name finds its models, and the
 * maker's own provider comes before a reseller of the same model.
 */

import { describe, expect, it } from "vitest";
import {
    isOfficialProvider,
    modelIndex,
    modelMaker,
    searchModels,
    type ModelSelectorProvider
} from "@/components/polar/elements/model-selector";

const PROVIDERS: ModelSelectorProvider[] = [
    {
        provider: "openrouter",
        name: "OpenRouter",
        models: [
            {
                provider: "openrouter",
                model: "amazon/ergo-1.0",
                name: "Amazon: Ergo 1.0",
                reasoning: false
            },
            {
                provider: "openrouter",
                model: "anthropic/claude-opus-5-5",
                name: "Claude Opus 5.5",
                reasoning: true
            }
        ]
    },
    {
        provider: "anthropic",
        name: "Anthropic",
        models: [
            {
                provider: "anthropic",
                model: "claude-opus-5-5",
                name: "Claude Opus 5.5",
                reasoning: true
            }
        ]
    },
    {
        provider: "amazon-bedrock",
        name: "Amazon Bedrock",
        models: [
            {
                provider: "amazon-bedrock",
                model: "eu.anthropic.claude-opus-5-5",
                name: "Claude Opus 5.5 (EU)",
                reasoning: true
            },
            {
                provider: "amazon-bedrock",
                model: "global.amazon.ergo-1.0",
                name: "Ergo 1.0 (Global)",
                reasoning: false
            }
        ]
    }
];

function search(query: string): string[] {
    return searchModels(PROVIDERS, modelIndex(PROVIDERS), query).map((entry) => entry.provider);
}

describe("model maker", () => {
    it("reads the vendor from the id, past a cross-region prefix", () => {
        expect(modelMaker("global.amazon.ergo-1.0")).toBe("amazon");
        expect(modelMaker("eu.anthropic.claude-opus-5-5")).toBe("anthropic");
        expect(modelMaker("amazon/ergo-1.0")).toBe("amazon");
    });

    it("reads it from the family when the id names no vendor", () => {
        expect(modelMaker("claude-opus-5-5")).toBe("anthropic");
        expect(modelMaker("gpt-5")).toBe("openai");
        expect(modelMaker("something-unknown")).toBeNull();
        // A version's dot names no vendor.
        expect(modelMaker("gpt-5.5")).toBe("openai");
        expect(modelMaker("glm-5.2")).toBe("zai");
        expect(modelMaker("unheard-of-1.5")).toBeNull();
    });

    it("counts only the maker's own provider as official", () => {
        expect(isOfficialProvider("amazon-bedrock", "global.amazon.ergo-1.0")).toBe(true);
        expect(isOfficialProvider("amazon-bedrock", "eu.anthropic.claude-opus-5-5")).toBe(false);
        expect(isOfficialProvider("openrouter", "amazon/ergo-1.0")).toBe(false);
        expect(isOfficialProvider("anthropic", "claude-opus-5-5")).toBe(true);
        expect(isOfficialProvider("opencode-free", "claude-opus-5-5")).toBe(false);
    });
});

describe("model search", () => {
    it("puts Amazon's own provider first for an Amazon model", () => {
        expect(search("ergo")[0]).toBe("amazon-bedrock");
    });

    it("puts Anthropic first for Claude, ahead of the clouds that resell it", () => {
        expect(search("claude opus")[0]).toBe("anthropic");
    });

    it("matches each word in any field: a provider's name and part of a model's id", () => {
        const providers: ModelSelectorProvider[] = [
            ...PROVIDERS,
            {
                provider: "kitani",
                name: "Kitani",
                models: [
                    {
                        provider: "kitani",
                        model: "qwen/qwen4-35b-a3b-uncensored",
                        name: "Qwen4 35B A3B Uncensored",
                        reasoning: false
                    },
                    {
                        provider: "kitani",
                        model: "qwen/qwen4-35b-a3b",
                        name: "Qwen4 35B A3B",
                        reasoning: false
                    }
                ]
            }
        ];
        const found = searchModels(providers, modelIndex(providers), "kitani unce");
        expect(found.map((entry) => entry.provider)).toEqual(["kitani"]);
        expect(found[0]?.models.map((model) => model.model)).toEqual([
            "qwen/qwen4-35b-a3b-uncensored"
        ]);
    });

    it("finds a provider's models by the provider's name", () => {
        const found = searchModels(PROVIDERS, modelIndex(PROVIDERS), "bedrock");
        expect(found.map((entry) => entry.provider)).toEqual(["amazon-bedrock"]);
        expect(found[0]?.models).toHaveLength(2);
    });

    it("keeps the providers' own order when nothing is searched", () => {
        expect(search("")).toEqual(["openrouter", "anthropic", "amazon-bedrock"]);
    });
});

describe("provider aliases", () => {
    it("finds Amazon Bedrock by the name people use for it", () => {
        expect(search("aws")).toEqual(["amazon-bedrock"]);
        expect(search("AWS")).toEqual(["amazon-bedrock"]);
    });

    it("keeps an alias from changing what a model's own name finds", () => {
        expect(search("ergo")[0]).toBe("amazon-bedrock");
    });
});
