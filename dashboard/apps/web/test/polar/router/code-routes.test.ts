/**
 * Every model provider can be used in Code: Polar can call it, so it is a
 * source of its own there, and a key-paid source runs on Polaris's native
 * engine, which reaches every provider through Polaris's own compatible API -
 * whatever wire the provider speaks.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/polar/access", () => ({
    polarAccessFor: async () => ({ use: true, spend: false }),
    polarKeySources: async () => new Map(),
    polarCredentialFor: async () => null,
    polarCredentialsFor: async () => []
}));
vi.mock("@/lib/agents/model-catalog", () => ({ listCatalogModels: async () => [] }));
import { engineFor, NATIVE_ENGINE } from "@/lib/polar/native/engine-choice";
import { polarSourcesFor } from "@/lib/polar/agents/code-sources";
import { modelProviders } from "@/lib/agents/agent-providers";
import { PROVIDER_ENDPOINTS } from "@/lib/polar/provider-endpoints";
import { CLOUD_PROVIDERS } from "@/lib/agents/cloud-credentials";
import { SPEECH_PROVIDER_SEEDS } from "@/lib/integrations/speech-providers";

const { polarServesProvider } = await import("@/lib/polar/models");

/** Providers with no route, each with why. */
const NO_ROUTE: Readonly<Record<string, string>> = {
    llama: "no chat address: Meta's Llama API documents none Polaris could confirm"
};

const speech = new Set<string>(SPEECH_PROVIDER_SEEDS.map((seed) => seed.slug));
const PROVIDERS = [
    ...new Set([...modelProviders().map((provider) => provider.slug), ...Object.keys(PROVIDER_ENDPOINTS), ...CLOUD_PROVIDERS])
].filter((slug) => !speech.has(slug));

describe("every provider in Code", () => {
    it("has providers to check", () => {
        expect(PROVIDERS.length).toBeGreaterThan(100);
    });

    it.each(PROVIDERS.filter((slug) => !(slug in NO_ROUTE)))("%s runs on the native engine", (slug) => {
        expect(polarServesProvider(slug)).toBe(true);
        const [source] = polarSourcesFor(
            [{ provider: slug, name: slug, payers: ["own"], models: [{ provider: slug, model: "m", name: "m", reasoning: false, attachment: false }] }],
            []
        );
        expect(
            engineFor({ source: source!, fallback: "opencode", setting: null, override: null, known: [], installed: null })
        ).toBe(NATIVE_ENGINE);
    });

    it("keeps no excuse for a provider that has a route", () => {
        for (const slug of Object.keys(NO_ROUTE)) expect(polarServesProvider(slug), slug).toBe(false);
    });
});
