/**
 * The per-key Bedrock list: answered from what is kept, read behind it, and
 * never waited on. The reader is injected; nothing here calls AWS.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { writeCloudSecret } from "@/lib/agents/cloud-credentials";
import { bedrockListFor, forgetBedrockLists, warmBedrockList } from "@/lib/polar/bedrock-list";
import { BedrockListError, normalizeBedrock, type BedrockCatalog } from "@/lib/marketplace/bedrock";

// The AI SDK is not needed to map ids; the signer is never reached.
vi.mock("@/lib/polar/cloud-models", () => ({ bedrockSigningFetch: () => fetch }));

const secret = writeCloudSecret({
    provider: "amazon-bedrock",
    method: "api-key",
    region: "eu-west-1",
    apiKey: "bedrock-test-key"
});

const catalog: BedrockCatalog = normalizeBedrock({
    modelSummaries: [{ modelId: "amazon.nova-lite-v1:0", modelName: "Nova Lite", inputModalities: ["TEXT"], outputModalities: ["TEXT"], inferenceTypesSupported: ["ON_DEMAND"] }]
});

beforeEach(() => {
    forgetBedrockLists();
    vi.useRealTimers();
});

describe("Bedrock list per key", () => {
    it("answers null at first without waiting, then what was read", async () => {
        const read = vi.fn(async () => catalog);
        expect(bedrockListFor(secret, read)).toBeNull();
        await warmBedrockList(secret, read);
        expect(bedrockListFor(secret, read)).toEqual({ region: "eu-west-1", catalog, unreadable: null });
        expect(read).toHaveBeenCalledTimes(1);
    });

    it("reads a stale list again behind the answer, which stays the old one", async () => {
        vi.useFakeTimers();
        const read = vi.fn(async () => catalog);
        await warmBedrockList(secret, read);
        vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
        expect(bedrockListFor(secret, read)?.catalog).toBe(catalog);
        expect(read).toHaveBeenCalledTimes(2);
    });

    it("says why a key cannot list, and keeps asking at a distance", async () => {
        const read = vi.fn(async () => {
            throw new BedrockListError("permission", 403);
        });
        await warmBedrockList(secret, read);
        expect(bedrockListFor(secret, read)).toEqual({ region: "eu-west-1", catalog: null, unreadable: "permission" });
        expect(read).toHaveBeenCalledTimes(1);
    });

    it("keeps the last list through a failed read, not through a revoked permission", async () => {
        vi.useFakeTimers();
        await warmBedrockList(secret, async () => catalog);
        vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
        await warmBedrockList(secret, async () => {
            throw new BedrockListError("failed", 500);
        });
        expect(bedrockListFor(secret, async () => catalog)?.catalog).toBe(catalog);
        vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
        await warmBedrockList(secret, async () => {
            throw new BedrockListError("permission", 403);
        });
        expect(bedrockListFor(secret, async () => catalog)?.unreadable).toBe("permission");
    });

    it("is not a list for a secret that is not a Bedrock key", () => {
        const read = vi.fn(async () => catalog);
        expect(bedrockListFor("not a key", read)).toBeNull();
        expect(read).not.toHaveBeenCalled();
    });
});
