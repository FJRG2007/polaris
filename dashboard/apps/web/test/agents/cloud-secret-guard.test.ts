import { describe, expect, it } from "vitest";
import {
    assertCloudSecretReadable,
    RawCloudSecretError,
    writeCloudSecret
} from "@/lib/agents/cloud-credentials";
import { classifyProviderFailure } from "@/lib/polar/provider-failure";
import { CloudCredentialError, cloudLanguageModel } from "@/lib/polar/cloud-models";

const stored = writeCloudSecret({
    provider: "amazon-bedrock",
    method: "api-key",
    apiKey: "fixture-key",
    region: "us-east-1"
} as never);

describe("assertCloudSecretReadable", () => {
    it("refuses a bare secret for a cloud provider", () => {
        expect(() => assertCloudSecretReadable("amazon-bedrock", "fixture-key")).toThrow(RawCloudSecretError);
    });
    it("accepts the stored form, an unchanged secret and other providers", () => {
        expect(() => assertCloudSecretReadable("amazon-bedrock", stored)).not.toThrow();
        expect(() => assertCloudSecretReadable("amazon-bedrock", undefined)).not.toThrow();
        expect(() => assertCloudSecretReadable("openai", "sk-fixture")).not.toThrow();
    });
});

describe("an unreadable stored cloud key", () => {
    it("throws a typed error the chat classifies as the key", () => {
        let caught: unknown;
        try {
            cloudLanguageModel("fixture-key", "global.amazon.ergo-1.0");
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(CloudCredentialError);
        expect(classifyProviderFailure(caught).kind).toBe("key");
    });
});

describe("Bedrock profile refusals", () => {
    it("reads an inference profile refusal as a model problem", () => {
        const error = { statusCode: 400, message: "Invocation with on-demand throughput isn't supported. Retry with an inference profile." };
        expect(classifyProviderFailure(error).kind).toBe("model");
    });
});
