import { describe, expect, it } from "vitest";
import {
    cloudCredentialSchema,
    cloudEditView,
    mergeCloudDraft,
    readCloudSecret,
    writeCloudSecret,
    type CloudCredential
} from "@/lib/agents/cloud-credentials";

const bedrock: CloudCredential = {
    provider: "amazon-bedrock",
    method: "api-key",
    apiKey: "fixture-bedrock-key",
    region: "us-east-1"
};

function merged(stored: CloudCredential | null, draft: Record<string, unknown>) {
    return cloudCredentialSchema.safeParse(
        mergeCloudDraft("amazon-bedrock", stored as Record<string, unknown> | null, draft)
    );
}

describe("what an edit form opens with", () => {
    it("carries the method and non-secret fields, and only names the secrets held", () => {
        const view = cloudEditView(bedrock);
        expect(view).toEqual({ method: "api-key", values: { region: "us-east-1" }, kept: ["apiKey"] });
        expect(JSON.stringify(view)).not.toContain("fixture-bedrock-key");
    });

    it("has nothing for a raw key", () => {
        expect(readCloudSecret("fixture-bedrock-key")).toBeNull();
        expect(cloudEditView(readCloudSecret("fixture-bedrock-key"))).toBeNull();
    });

    it("lists deployments as the form types them", () => {
        const azure = cloudCredentialSchema.parse({
            provider: "azure",
            method: "key",
            endpoint: "my-resource",
            apiKey: "fixture-azure-key",
            deployments: ["gpt-a", "gpt-b"]
        });
        expect(cloudEditView(azure)?.values).toEqual({
            endpoint: "https://my-resource.openai.azure.com",
            deployments: "gpt-a, gpt-b"
        });
    });
});

describe("merging an edit with the stored credential", () => {
    it("keeps a secret left blank and takes the changed region", () => {
        const result = merged(bedrock, { method: "api-key", apiKey: "", region: "eu-west-1" });
        expect(result.success && result.data).toEqual({ ...bedrock, region: "eu-west-1" });
    });

    it("takes a retyped secret over the stored one", () => {
        const result = merged(bedrock, { method: "api-key", apiKey: "fixture-new-key", region: "us-east-1" });
        expect(result.success && result.data).toMatchObject({ apiKey: "fixture-new-key" });
    });

    it("needs the new method's secrets when the method changes", () => {
        const draft = { method: "keys", accessKeyId: "AKIAFIXTUREFIXTURE1", secretAccessKey: "", region: "us-east-1" };
        expect(merged(bedrock, draft).success).toBe(false);
        const filled = merged(bedrock, { ...draft, secretAccessKey: "fixture-secret" });
        expect(filled.success && filled.data).toMatchObject({ method: "keys", secretAccessKey: "fixture-secret" });
        expect(filled.success && "apiKey" in filled.data).toBe(false);
    });

    it("repairs a raw key only once its method and region are given", () => {
        expect(merged(null, { method: "api-key", apiKey: "", region: "us-east-1" }).success).toBe(false);
        expect(merged(null, { method: "api-key", apiKey: "fixture-bedrock-key", region: "" }).success).toBe(false);
        const repaired = merged(null, { method: "api-key", apiKey: "fixture-bedrock-key", region: "us-east-1" });
        expect(repaired.success && repaired.data).toEqual(bedrock);
        if (repaired.success) expect(readCloudSecret(writeCloudSecret(repaired.data))).toEqual(bedrock);
    });

    it("does not carry a session token over a retyped secret key", () => {
        const keys = cloudCredentialSchema.parse({
            provider: "amazon-bedrock",
            method: "keys",
            accessKeyId: "AKIAFIXTUREFIXTURE1",
            secretAccessKey: "fixture-secret",
            sessionToken: "fixture-session",
            region: "us-east-1"
        });
        const draft = { method: "keys", accessKeyId: "AKIAFIXTUREFIXTURE1", region: "us-east-1" };
        const kept = merged(keys, { ...draft, secretAccessKey: "" });
        expect(kept.success && kept.data).toMatchObject({ sessionToken: "fixture-session" });
        const retyped = merged(keys, { ...draft, secretAccessKey: "fixture-secret-2" });
        expect(retyped.success && retyped.data).not.toHaveProperty("sessionToken", "fixture-session");
    });

    it("never takes the provider from the form", () => {
        const result = mergeCloudDraft("amazon-bedrock", bedrock, { provider: "azure", method: "api-key" });
        expect(result.provider).toBe("amazon-bedrock");
    });

    it("keeps a stored service account while its project changes", () => {
        const vertex = cloudCredentialSchema.parse({
            provider: "google-vertex",
            method: "service-account",
            serviceAccount: {
                type: "service_account",
                project_id: "fixture-project",
                private_key: "-----BEGIN PRIVATE KEY-----fixture",
                client_email: "fixture@fixture-project.iam.gserviceaccount.com"
            },
            project: "fixture-project",
            location: "global"
        });
        const result = cloudCredentialSchema.safeParse(
            mergeCloudDraft("google-vertex", vertex as Record<string, unknown>, {
                method: "service-account",
                serviceAccount: null,
                project: "other-project",
                location: "us-central1"
            })
        );
        expect(result.success && result.data).toMatchObject({
            project: "other-project",
            location: "us-central1",
            serviceAccount: { project_id: "fixture-project" }
        });
    });
});
