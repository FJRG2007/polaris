/**
 * A provider connected by API key offers every model it lists to that key, not
 * only what the public index carries: read from its own endpoint with the key,
 * kept for the next ask, and the index's list again when it cannot be read.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const reads: unknown[][] = [];
let answer: { slug: string; provider: string; modelId: string; name: string }[] | null = null;

vi.mock("@/lib/polar/access", () => ({
    polarAccessFor: async () => ({ use: true, spend: false }),
    polarKeySources: async () => new Map([["venice", "own"]]),
    polarCredentialFor: async () => ({ provider: "venice", secret: "venice-key", source: "own", baseUrl: null, gatewayModel: null }),
    polarCredentialsFor: async () => []
}));
vi.mock("@/lib/agents/model-catalog", () => ({
    getCatalogModel: async () => null,
    latestCatalogModels: async () => [],
    listCatalogModels: async () => [
        {
            slug: "venice/zai-org-glm-5",
            provider: "venice",
            modelId: "zai-org-glm-5",
            name: "GLM 5",
            contextTokens: 128_000,
            outputTokens: 8_000,
            effortRungs: [],
            reasoning: true,
            attachment: false,
            costInput: 1,
            costOutput: 2,
            inputModalities: ["text"],
            releaseDate: "2026-10-01"
        }
    ]
}));
vi.mock("@/lib/agents/endpoint-models", () => ({
    readModelsWithKey: async (...args: unknown[]) => {
        reads.push(args);
        return answer;
    }
}));

const { polarModelOptions } = await import("@/lib/polar/models");
const { forgetKeyListedModels } = await import("@/lib/polar/key-models");

const row = (modelId: string, name: string) => ({ slug: `venice/${modelId}`, provider: "venice", modelId, name });

beforeEach(() => {
    reads.length = 0;
    answer = [row("zai-org-glm-5", "GLM 5"), row("venice-uncensored", "Venice Uncensored"), row("qwen3-235b", "Qwen3 235B")];
    forgetKeyListedModels();
});

describe("a provider connected by API key", () => {
    it("offers every model it lists to the key, read once and kept", async () => {
        const [venice] = await polarModelOptions("u1", undefined, { waitForWindows: true });
        expect(venice?.provider).toBe("venice");
        expect(venice?.typedModels).toBe(true);
        expect(venice?.models.map((model) => model.model)).toEqual(["zai-org-glm-5", "venice-uncensored", "qwen3-235b"]);
        // The index's details where it has them, the provider's name elsewhere.
        expect(venice?.models[0]).toMatchObject({ name: "GLM 5", reasoning: true });
        expect(venice?.models[1]?.name).toBe("Venice Uncensored");
        expect(reads).toEqual([["venice", "https://api.venice.ai/api/v1", "venice-key"]]);
        await polarModelOptions("u1", undefined, { waitForWindows: true });
        expect(reads).toHaveLength(1);
    });

    it("goes by what the picker read on a turn, and never reads the list for one", async () => {
        const turn = async (user: string) => (await polarModelOptions(user))[0]?.models.map((model) => model.model);
        expect(await turn("u2")).toEqual(["zai-org-glm-5"]);
        expect(reads).toHaveLength(0);
        await polarModelOptions("u2", undefined, { waitForWindows: true });
        expect(await turn("u2")).toEqual(["zai-org-glm-5", "venice-uncensored", "qwen3-235b"]);
        expect(reads).toHaveLength(1);
    });

    it("offers the index's list when the provider's cannot be read", async () => {
        answer = null;
        const [venice] = await polarModelOptions("u1", undefined, { waitForWindows: true });
        expect(venice?.models.map((model) => model.model)).toEqual(["zai-org-glm-5"]);
    });
});
