import { describe, expect, it } from "vitest";
import { pickTarget } from "@/lib/marketplace/pick-provider";

const providers = {
    slugForPrefix: (prefix: string) => (prefix === "google" ? "google-ai" : null),
    takesTypedModels: (slug: string) => ["openrouter", "openai", "google-ai"].includes(slug)
};

describe("pickTarget", () => {
    it("sends an OpenRouter model to the OpenRouter provider with its full id", () => {
        const entry = { id: "openrouter:meta/llama-4", source: "openrouter", modelId: "meta/llama-4" };
        expect(pickTarget(entry, providers)).toEqual({ provider: "openrouter", model: "meta/llama-4" });
    });

    it("maps a models.dev prefix to the Polaris slug", () => {
        const entry = { id: "models.dev:google/gemini-x", source: "models.dev", modelId: "gemini-x" };
        expect(pickTarget(entry, providers)).toEqual({ provider: "google-ai", model: "gemini-x" });
    });

    it("keeps a prefix that is already a slug", () => {
        const entry = { id: "models.dev:openai/gpt-x", source: "models.dev", modelId: "gpt-x" };
        expect(pickTarget(entry, providers)).toEqual({ provider: "openai", model: "gpt-x" });
    });

    it("refuses a provider chat cannot call with a typed id", () => {
        const entry = { id: "models.dev:cohere/command", source: "models.dev", modelId: "command" };
        expect(pickTarget(entry, providers)).toBeNull();
    });

    it("refuses sources nobody here hosts", () => {
        expect(pickTarget({ id: "huggingface:a/b", source: "huggingface", modelId: "a/b" }, providers)).toBeNull();
        expect(pickTarget({ id: "bedrock:x", source: "bedrock", modelId: "x" }, providers)).toBeNull();
    });
});
