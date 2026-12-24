import { describe, expect, it } from "vitest";
import {
    kindOf,
    looksUncensored,
    normalizeHub,
    normalizeModelsDev,
    normalizeOpenRouter,
    wrapList
} from "@/lib/marketplace/normalize";

describe("helpers", () => {
    it("wrapList trims, lowercases and dedupes", () => {
        expect(wrapList([" Text ", "text", "Image"])).toBe(",text,image,");
        expect(wrapList([])).toBe("");
    });

    it("kindOf maps modalities", () => {
        expect(kindOf(["text"], ["text"])).toBe("text");
        expect(kindOf(["text"], ["image"])).toBe("image");
        expect(kindOf(["text"], ["audio"])).toBe("tts");
        expect(kindOf(["audio"], ["text"])).toBe("stt");
        expect(kindOf(["text"], ["embedding"])).toBe("embedding");
    });

    it("looksUncensored only trusts names and tags", () => {
        expect(looksUncensored("foo/Llama-abliterated")).toBe(true);
        expect(looksUncensored("foo/model-uncensored")).toBe(true);
        expect(looksUncensored("foo/plain-model", "chat")).toBe(false);
    });
});

describe("normalizeModelsDev", () => {
    it("reads provider models", () => {
        const rows = normalizeModelsDev({
            acme: {
                name: "Acme",
                models: {
                    one: {
                        id: "one",
                        name: "One",
                        release_date: "2025-03",
                        open_weights: true,
                        limit: { context: 128000 },
                        cost: { input: 1, output: 2 },
                        modalities: { input: ["text"], output: ["text"] }
                    }
                }
            }
        });
        expect(rows).toHaveLength(1);
        expect(rows[0].id).toBe("models.dev:acme/one");
        expect(rows[0].maker).toBe("Acme");
        expect(rows[0].contextTokens).toBe(128000);
        expect(rows[0].priceIn).toBe(1);
        expect(rows[0].tokensPerSec).toBeNull();
    });

    it("returns nothing for junk", () => {
        expect(normalizeModelsDev(null)).toEqual([]);
        expect(normalizeModelsDev("x")).toEqual([]);
    });
});

describe("normalizeOpenRouter", () => {
    it("converts per-token prices to per-million", () => {
        const rows = normalizeOpenRouter({
            data: [
                {
                    id: "acme/model-uncensored",
                    name: "Acme: Model",
                    created: 1_700_000_000,
                    description: "d",
                    context_length: 32000,
                    architecture: { input_modalities: ["text"], output_modalities: ["text"] },
                    pricing: { prompt: "0.000001", completion: "0.000002" }
                }
            ]
        });
        expect(rows).toHaveLength(1);
        expect(rows[0].id).toBe("openrouter:acme/model-uncensored");
        expect(rows[0].maker).toBe("Acme");
        expect(rows[0].priceIn).toBeCloseTo(1);
        expect(rows[0].priceOut).toBeCloseTo(2);
        expect(rows[0].uncensored).toBe(true);
        expect(rows[0].paramsB).toBeNull();
    });

    it("reads a model's size off its name, for the size filter", () => {
        const rows = normalizeOpenRouter({
            data: [{ id: "meta-llama/llama-3.1-70b-instruct", name: "Meta: Llama 3.1 70B" }]
        });
        expect(rows[0].paramsB).toBe(70);
    });
});

describe("normalizeHub", () => {
    it("keeps known pipelines and flags open weights", () => {
        const rows = normalizeHub([
            {
                id: "org/voice",
                pipeline_tag: "text-to-speech",
                tags: ["license:mit", "tts"],
                downloads: 5,
                createdAt: "2025-01-01T00:00:00Z"
            },
            { id: "org/other", pipeline_tag: "fill-mask", tags: [], downloads: 1 }
        ]);
        expect(rows).toHaveLength(1);
        expect(rows[0].id).toBe("huggingface:org/voice");
        expect(rows[0].license).toBe("mit");
        expect(rows[0].openWeights).toBe(true);
        expect(rows[0].hosts).toBe(",huggingface,");
        expect(rows[0].kind).toBe("tts");
    });

    it("marks a model Inference Providers serves, only when the list is the served one", () => {
        const payload = [
            { id: "org/chat", pipeline_tag: "text-generation", tags: [], downloads: 1 }
        ];
        expect(normalizeHub(payload)[0].hosts).toBe(",huggingface,");
        expect(normalizeHub(payload, true)[0].hosts).toBe(",huggingface,hfrouter,");
    });
});
