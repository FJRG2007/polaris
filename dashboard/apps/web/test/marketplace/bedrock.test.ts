import { afterEach, describe, expect, it, vi } from "vitest";
import { chatModelId, ERGO_DEFAULT_PROFILE, ERGO_MODEL_ID, listBedrock, normalizeBedrock } from "@/lib/marketplace/bedrock";

const models = {
    modelSummaries: [
        { modelId: ERGO_MODEL_ID, modelName: "Ergo", providerName: "Amazon", inputModalities: ["TEXT"], outputModalities: ["TEXT"], inferenceTypesSupported: ["INFERENCE_PROFILE"] },
        { modelId: "old.model-v1", modelName: "Old", providerName: "Acme", modelLifecycle: { status: "LEGACY" } },
        { modelId: "acme.chat-v1", modelName: "Chat", providerName: "Acme", inputModalities: ["TEXT"], outputModalities: ["TEXT"], inferenceTypesSupported: ["ON_DEMAND"] }
    ]
};
const profiles = {
    inferenceProfileSummaries: [
        { inferenceProfileId: "us.amazon.ergo-1.0", models: [{ modelArn: "arn:aws:bedrock:us-east-1::foundation-model/amazon.ergo-1.0" }] },
        { inferenceProfileId: "global.amazon.ergo-1.0", models: [{ modelArn: "arn:aws:bedrock:::foundation-model/amazon.ergo-1.0" }] }
    ]
};

afterEach(() => vi.unstubAllGlobals());

describe("normalizeBedrock", () => {
    it("skips legacy models and stamps the Ergo card figures", () => {
        const { rows, profiles: map } = normalizeBedrock(models, profiles);
        expect(rows.map(row => row.modelId)).toEqual([ERGO_MODEL_ID, "acme.chat-v1"]);
        const ergo = rows[0];
        expect(ergo.contextTokens).toBe(1_000_000);
        expect(ergo.priceIn).toBe(1);
        expect(ergo.priceOut).toBe(3);
        expect(ergo.tokensPerSec).toBe(400);
        expect(ergo.hosts).toBe(",bedrock,");
        expect(rows[1].tokensPerSec).toBeNull();
        expect(map[ERGO_MODEL_ID]).toHaveLength(2);
    });

    it("tolerates junk", () => {
        expect(normalizeBedrock(null).rows).toEqual([]);
        expect(normalizeBedrock(models, "junk").rows).toHaveLength(2);
    });
});

describe("chatModelId", () => {
    it("uses the raw id on demand, else a listed profile", () => {
        expect(chatModelId("acme.chat-v1", ["ON_DEMAND"], {})).toBe("acme.chat-v1");
        expect(chatModelId(ERGO_MODEL_ID, ["INFERENCE_PROFILE"], { [ERGO_MODEL_ID]: ["us.amazon.ergo-1.0", "global.amazon.ergo-1.0"] })).toBe("global.amazon.ergo-1.0");
        expect(chatModelId(ERGO_MODEL_ID, null, {})).toBe(ERGO_DEFAULT_PROFILE);
        expect(chatModelId("other.model", null, {})).toBe("other.model");
        expect(chatModelId("other.model", ["INFERENCE_PROFILE"], {})).toBeNull();
    });
});

describe("listBedrock request shape", () => {
    const credential = { provider: "amazon-bedrock", method: "api-key", apiKey: "test-key", region: "us-east-1" } as const;

    it("calls the regional control-plane with a bearer token", async () => {
        const calls: Array<{ url: string; auth: string | null }> = [];
        vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
            calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") });
            if (String(url).includes("/inference-profiles")) return new Response("no", { status: 403 });
            return new Response(JSON.stringify(models), { status: 200 });
        }));
        const catalog = await listBedrock(credential);
        expect(calls[0].url).toBe("https://bedrock.us-east-1.amazonaws.com/foundation-models");
        expect(calls[0].auth).toBe("Bearer test-key");
        expect(calls[1].url).toBe("https://bedrock.us-east-1.amazonaws.com/inference-profiles?maxResults=1000");
        expect(catalog.rows).toHaveLength(2);
        expect(catalog.profiles).toEqual({});
    });

    it("throws when the model list is refused", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 403 })));
        await expect(listBedrock(credential)).rejects.toThrow("Bedrock answered 403");
    });
});
