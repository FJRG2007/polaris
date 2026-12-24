/**
 * What the picker offers for a Bedrock key, and the id each choice is called
 * under: on demand by its id, profile-only through the Region's profile.
 */

import { describe, expect, it, vi } from "vitest";
import { choicesFromCatalog, choicesFromIndex } from "@/lib/polar/bedrock-picker";
import { geographyPrefixes, normalizeBedrock, pickProfile } from "@/lib/marketplace/bedrock";

// The AI SDK is not needed to map ids; the signer is never reached.
vi.mock("@/lib/polar/cloud-models", () => ({ bedrockSigningFetch: () => fetch }));

const TEXT = { inputModalities: ["TEXT"], outputModalities: ["TEXT"] };

const models = {
    modelSummaries: [
        { modelId: "amazon.nova-lite-v1:0", modelName: "Nova Lite", ...TEXT, inferenceTypesSupported: ["ON_DEMAND"] },
        { modelId: "anthropic.claude-opus-4-5-v1:0", modelName: "Claude Opus 4.5", ...TEXT, inferenceTypesSupported: ["INFERENCE_PROFILE"] },
        { modelId: "anthropic.claude-3-haiku-v1:0", modelName: "Claude 3 Haiku", ...TEXT, inferenceTypesSupported: ["ON_DEMAND"], modelLifecycle: { status: "LEGACY" } },
        { modelId: "qwen.qwen3-coder-next", modelName: "Qwen3 Coder Next", ...TEXT, inferenceTypesSupported: ["INFERENCE_PROFILE"] },
        { modelId: "amazon.titan-embed-text-v2:0", modelName: "Titan Embeddings", inputModalities: ["TEXT"], outputModalities: ["EMBEDDING"], inferenceTypesSupported: ["ON_DEMAND"] }
    ]
};

const profiles = {
    inferenceProfileSummaries: [
        { inferenceProfileId: "global.anthropic.claude-opus-4-5-v1:0", status: "ACTIVE", models: [{ modelArn: "arn:aws:bedrock:eu-west-1::foundation-model/anthropic.claude-opus-4-5-v1:0" }] },
        { inferenceProfileId: "eu.anthropic.claude-opus-4-5-v1:0", status: "ACTIVE", models: [{ modelArn: "arn:aws:bedrock:eu-west-1::foundation-model/anthropic.claude-opus-4-5-v1:0" }] },
        { inferenceProfileId: "us.anthropic.claude-opus-4-5-v1:0", status: "INACTIVE", models: [{ modelArn: "arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-opus-4-5-v1:0" }] }
    ]
};

describe("Bedrock picker from the account's own lists", () => {
    const catalog = normalizeBedrock(models, profiles);

    it("calls an on-demand model by its own id", () => {
        const nova = choicesFromCatalog(catalog, "eu-west-1").find((choice) => choice.baseId === "amazon.nova-lite-v1:0");
        expect(nova).toEqual({ id: "amazon.nova-lite-v1:0", baseId: "amazon.nova-lite-v1:0", name: "Nova Lite", via: null });
    });

    it("calls a profile-only model through the Region's geography and names it", () => {
        const opus = choicesFromCatalog(catalog, "eu-west-1").find((choice) => choice.baseId.includes("opus"));
        expect(opus).toMatchObject({ id: "eu.anthropic.claude-opus-4-5-v1:0", via: "eu", name: "Claude Opus 4.5 (EU)" });
    });

    it("falls to global when the Region's geography is not listed", () => {
        const opus = choicesFromCatalog(catalog, "sa-east-1").find((choice) => choice.baseId.includes("opus"));
        expect(opus).toMatchObject({ id: "global.anthropic.claude-opus-4-5-v1:0", name: "Claude Opus 4.5 (Global)" });
    });

    it("drops legacy models, text-less models and profile-only models no profile serves", () => {
        const ids = choicesFromCatalog(catalog, "eu-west-1").map((choice) => choice.baseId);
        expect(ids).toEqual(["amazon.nova-lite-v1:0", "anthropic.claude-opus-4-5-v1:0"]);
    });

    it("ignores an inactive profile", () => {
        expect(catalog.profiles["anthropic.claude-opus-4-5-v1:0"]).not.toContain("us.anthropic.claude-opus-4-5-v1:0");
    });

    it("reads a list with nothing parseable as no models", () => {
        expect(choicesFromCatalog(normalizeBedrock({ nope: 1 }, null), "eu-west-1")).toEqual([]);
    });
});

describe("Region geography", () => {
    it("ranks the Region's geography before global", () => {
        expect(geographyPrefixes("eu-central-1")).toEqual(["eu"]);
        expect(geographyPrefixes("us-gov-west-1")).toEqual(["us-gov"]);
        expect(geographyPrefixes("ap-southeast-2")).toEqual(["au", "apac"]);
        expect(geographyPrefixes("ap-south-1")).toEqual(["apac"]);
        expect(geographyPrefixes("sa-east-1")).toEqual([]);
        expect(pickProfile(["global.x.y", "us.x.y"], "us-east-2")).toBe("us.x.y");
        expect(pickProfile(["us.x.y", "global.x.y"], "sa-east-1")).toBe("global.x.y");
    });
});

describe("Bedrock picker when the list cannot be read", () => {
    const indexed = [
        { modelId: "anthropic.claude-opus-4-5-v1:0", name: "Claude Opus 4.5" },
        { modelId: "eu.anthropic.claude-opus-4-5-v1:0", name: "Claude Opus 4.5 (EU)" },
        { modelId: "us.anthropic.claude-opus-4-5-v1:0", name: "Claude Opus 4.5 (US)" },
        { modelId: "global.anthropic.claude-opus-4-5-v1:0", name: "Claude Opus 4.5 (Global)" },
        { modelId: "amazon.nova-lite-v1:0", name: "Nova Lite" }
    ];

    it("drops other geographies' profiles and translates a profile-only model", () => {
        const ids = choicesFromIndex(indexed, "eu-west-1").map((choice) => choice.id);
        expect(ids).toEqual([
            "eu.anthropic.claude-opus-4-5-v1:0",
            "global.anthropic.claude-opus-4-5-v1:0",
            "amazon.nova-lite-v1:0"
        ]);
    });

    it("labels once, never twice", () => {
        const names = choicesFromIndex(indexed, "eu-west-1").map((choice) => choice.name);
        expect(names).toEqual(["Claude Opus 4.5 (EU)", "Claude Opus 4.5 (Global)", "Nova Lite"]);
    });

    it("uses global for a Region with no geography", () => {
        const first = choicesFromIndex([{ modelId: "anthropic.claude-sonnet-4-v1:0", name: "Claude Sonnet 4" }], "sa-east-1")[0];
        expect(first).toMatchObject({ id: "global.anthropic.claude-sonnet-4-v1:0", via: "global" });
    });
});
