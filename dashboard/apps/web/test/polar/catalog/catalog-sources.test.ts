/**
 * The catalog's new figures come only from sources that publish them: the
 * longest answer and the cached-prompt price from models.dev and OpenRouter,
 * the longest prompt only where models.dev lists one. A source that says
 * nothing leaves the field null - shown as a dash - and never a guess.
 */

import { describe, expect, it } from "vitest";
import {
    modelKeyOf,
    normalizeHub,
    normalizeModelsDev,
    normalizeOpenRouter
} from "@/lib/marketplace/normalize";

describe("models.dev", () => {
    it("reads max output, max input and the cache-read price as published", () => {
        const [row] = normalizeModelsDev({
            example: {
                name: "Example Labs",
                models: {
                    "example-large": {
                        id: "example-large",
                        name: "Example Large",
                        limit: { context: 400_000, output: 128_000, input: 272_000 },
                        cost: { input: 1.25, output: 10, cache_read: 0.125 }
                    }
                }
            }
        });
        expect(row).toMatchObject({
            contextTokens: 400_000,
            maxOutputTokens: 128_000,
            maxInputTokens: 272_000,
            priceIn: 1.25,
            priceOut: 10,
            priceCachedIn: 0.125
        });
    });

    it("leaves what the model does not publish unknown", () => {
        const [row] = normalizeModelsDev({
            example: { models: { small: { limit: { context: 8_000 }, cost: { input: 0.1 } } } }
        });
        expect(row).toMatchObject({
            maxOutputTokens: null,
            maxInputTokens: null,
            priceCachedIn: null
        });
    });

    it("refuses a token count that is not a positive number", () => {
        const [row] = normalizeModelsDev({
            example: { models: { odd: { limit: { context: 8_000, output: 0, input: -5 } } } }
        });
        expect(row).toMatchObject({ maxOutputTokens: null, maxInputTokens: null });
    });
});

describe("OpenRouter", () => {
    it("reads the top provider's max completion and the cache-read price per million", () => {
        const [row] = normalizeOpenRouter({
            data: [
                {
                    id: "example/large",
                    name: "Example: Large",
                    context_length: 1_050_000,
                    pricing: {
                        prompt: "0.000008",
                        completion: "0.00004",
                        input_cache_read: "0.0000004"
                    },
                    top_provider: { context_length: 1_050_000, max_completion_tokens: 128_000 }
                }
            ]
        });
        expect(row).toMatchObject({
            maxOutputTokens: 128_000,
            maxInputTokens: null,
            priceIn: 8,
            priceOut: 40,
            priceCachedIn: 0.4
        });
    });

    it("keeps a missing cache price and max completion null", () => {
        const [row] = normalizeOpenRouter({
            data: [
                {
                    id: "example/plain",
                    pricing: { prompt: "0", completion: "0" },
                    top_provider: { max_completion_tokens: null }
                }
            ]
        });
        expect(row).toMatchObject({ maxOutputTokens: null, priceCachedIn: null, priceIn: 0 });
    });
});

describe("Hugging Face", () => {
    it("publishes none of them", () => {
        const [row] = normalizeHub([{ id: "owner/Model-8B", pipeline_tag: "text-generation" }]);
        expect(row).toMatchObject({
            maxOutputTokens: null,
            maxInputTokens: null,
            priceCachedIn: null
        });
    });
});

describe("modelKeyOf", () => {
    it("groups the same model across providers by its id after the last slash", () => {
        expect(modelKeyOf("example/Large-1")).toBe("large-1");
        expect(modelKeyOf("large-1")).toBe("large-1");
        expect(modelKeyOf("a/b/Large-1")).toBe("large-1");
    });
});
