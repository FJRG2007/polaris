/**
 * Polar reaches every catalog provider whose chat endpoint is known, not
 * only the nine it started with, and talks to each in its own wire format.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/polar/access", () => ({
    polarAccessFor: async () => ({ use: true, spend: false }),
    polarKeySources: async () => new Map(),
    polarCredentialFor: async () => null,
    polarCredentialsFor: async () => []
}));
vi.mock("@/lib/agents/model-catalog", () => ({ listCatalogModels: async () => [] }));
import { PROVIDER_ENDPOINTS } from "@/lib/polar/provider-endpoints";
import { MODEL_PROVIDER_SEEDS } from "@/lib/integrations/model-providers";

const { polarServesProvider, languageModel, takesTypedModels } = await import("@/lib/polar/models");

const credential = (provider: string) => ({
    provider,
    source: "own" as const,
    secret: "key",
    baseUrl: null,
    gatewayModel: null
});

describe("the providers Polar can call", () => {
    it("serves every provider it has an endpoint for, and each is a catalog provider", () => {
        const seeded = new Set(MODEL_PROVIDER_SEEDS.map((seed) => seed.slug));
        for (const slug of Object.keys(PROVIDER_ENDPOINTS)) {
            expect(seeded.has(slug), slug).toBe(true);
            expect(polarServesProvider(slug), slug).toBe(true);
        }
        expect(Object.keys(PROVIDER_ENDPOINTS).length).toBeGreaterThan(40);
    });

    it("keeps every endpoint on https with no trailing slash", () => {
        for (const [slug, endpoint] of Object.entries(PROVIDER_ENDPOINTS)) {
            expect(endpoint.baseUrl, slug).toMatch(/^https:\/\/[^\s]+[^/]$/);
        }
    });

    it("builds a client in the provider's own format", () => {
        expect(languageModel(credential("nvidia"), "meta/llama").provider).toContain("nvidia");
        expect(languageModel(credential("minimax"), "MiniMax-M3").provider).toContain("anthropic");
        expect(languageModel(credential("mistral"), "mistral-medium").provider).toContain("mistral");
        expect(languageModel(credential("venice"), "zai-org-glm-5").provider).toContain("venice");
    });

    it("still refuses a provider it has no way to reach", () => {
        // Cohere, then Venice, were the example until their OpenAI-compatible
        // endpoints were added.
        expect(polarServesProvider("deepinfra")).toBe(false);
        expect(() => languageModel(credential("deepinfra"), "glm")).toThrow();
        expect(polarServesProvider("cohere")).toBe(true);
        expect(polarServesProvider("venice")).toBe(true);
    });

    it("takes a typed model id only where the id goes to the provider as is", () => {
        expect(takesTypedModels("venice")).toBe(true);
        expect(takesTypedModels("openrouter")).toBe(true);
        expect(takesTypedModels("anthropic")).toBe(true);
        expect(takesTypedModels("claude-subscription")).toBe(false);
        expect(takesTypedModels("computer-models")).toBe(false);
        expect(takesTypedModels("github-copilot")).toBe(false);
        expect(takesTypedModels("azure")).toBe(false);
    });
});
