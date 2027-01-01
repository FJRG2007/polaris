/**
 * An Azure account offers what its resource has deployed, with a resource key
 * and with an Entra sign-in, and keeps the stored names when it may not list.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { azureDeploymentsFor, forgetAzureLists } from "../../src/lib/polar/azure-list";
import { chatDeployments, listAzureDeployments } from "../../src/lib/polar/cloud-models";
import { writeCloudSecret, type CloudCredential } from "../../src/lib/agents/cloud-credentials";

const key: CloudCredential = {
    provider: "azure",
    method: "key",
    endpoint: "https://fixture.openai.azure.com",
    apiKey: "fixture-key",
    deployments: ["stored"]
};

beforeEach(() => forgetAzureLists());

describe("Azure deployments", () => {
    it("keeps the chat ones of a resource's list", () => {
        const payload = {
            data: [
                { id: "chat", model: "gpt-5.1", object: "deployment" },
                { id: "vectors", model: "text-embedding-3-large" },
                { id: "claude-sonnet" }
            ]
        };
        expect(chatDeployments(payload)).toEqual(["chat", "claude-sonnet"]);
        expect(chatDeployments({ error: {} })).toBeNull();
    });

    it("asks with the resource key, and with an Entra token", async () => {
        const seen: Array<Record<string, string>> = [];
        const request = async (url: string, init?: RequestInit) => {
            if (url.includes("login.microsoftonline.com"))
                return Response.json({ access_token: "token", expires_in: 3600 });
            seen.push(init?.headers as Record<string, string>);
            return Response.json({ data: [{ id: "chat" }] });
        };
        expect((await listAzureDeployments(key, request)).names).toEqual(["chat"]);
        const entra: CloudCredential = {
            provider: "azure",
            method: "entra",
            endpoint: key.endpoint,
            tenantId: "00000000-0000-0000-0000-000000000000",
            clientId: "00000000-0000-0000-0000-000000000001",
            clientSecret: "fixture-secret",
            deployments: []
        };
        expect((await listAzureDeployments(entra, request)).names).toEqual(["chat"]);
        expect(seen).toEqual([{ "api-key": "fixture-key" }, { authorization: "Bearer token" }]);
    });

    it("offers the stored names until the resource answers, then its list", async () => {
        const secret = writeCloudSecret(key);
        const read = async () => ({ status: 200, names: ["fresh"] });
        expect(azureDeploymentsFor(secret, read)).toEqual(["stored"]);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(azureDeploymentsFor(secret, read)).toEqual(["fresh"]);
    });

    it("keeps the stored names when the key may not list", async () => {
        const secret = writeCloudSecret(key);
        const read = async () => ({ status: 403, names: null });
        azureDeploymentsFor(secret, read);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(azureDeploymentsFor(secret, read)).toEqual(["stored"]);
    });
});
