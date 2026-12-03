/**
 * A model id typed by hand in the picker reaches a provider that is sent the id
 * as is (its own API, an OpenAI-compatible endpoint), and nowhere else: a typed
 * id is never quietly swapped for the first listed model.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = {
    sources: [] as unknown[],
    credentials: [] as unknown[][],
    credential: { provider: "openai", secret: "own-key", source: "own" } as unknown
};

const CLOSED = { use: true, spend: false };

vi.mock("@/lib/polar/access", () => ({
    polarAccessFor: async () => CLOSED,
    polarKeySources: async (_userId: string, access: unknown) => {
        state.sources.push(access);
        return new Map([["openai", "own"]]);
    },
    polarCredentialFor: async (...args: unknown[]) => {
        state.credentials.push(args);
        return state.credential;
    },
    polarCredentialsFor: async (...args: unknown[]) => {
        state.credentials.push(args);
        return state.credential ? [state.credential] : [];
    }
}));
vi.mock("@/lib/agents/model-catalog", () => ({
    // A model the index still carries but the picker no longer offers.
    getCatalogModel: async (slug: string) => (slug === "openai/retired-1" ? { slug } : null),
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
    ]
}));

const { resolvePolarModel } = await import("@/lib/polar/models");
const { automaticChoice } = await import("@/lib/polar/shared");
const { PLAIN_TURN } = await import("@/lib/polar/automatic");

beforeEach(() => {
    state.sources = [];
    state.credentials = [];
    state.credential = { provider: "openai", secret: "own-key", source: "own" };
});

const typed = (model: string) => ({ ...automaticChoice(), provider: "openai", model, payer: null });

describe("a typed model id", () => {
    it("is answered on a provider that takes the id as is", async () => {
        const resolved = await resolvePolarModel("u1", typed("gpt-typed-9"), PLAIN_TURN);
        expect(typeof resolved).not.toBe("string");
        if (typeof resolved === "string") return;
        expect(resolved.option).toMatchObject({ provider: "openai", model: "gpt-typed-9" });
    });

    it("is not a way back to a model the picker stopped offering", async () => {
        // A thread left on it moves to a current model (`turn-plan.ts`).
        expect(await resolvePolarModel("u1", typed("retired-1"), PLAIN_TURN)).toBe("unknown_model");
    });

    it("still refuses an id that is not one", async () => {
        expect(await resolvePolarModel("u1", typed("not a model id"), PLAIN_TURN)).toBe("unknown_model");
    });
});
