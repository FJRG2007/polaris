import { generateText } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cloudLanguageModel } from "@/lib/polar/cloud-models";
import { cloudCredentialSchema, writeCloudSecret } from "@/lib/agents/cloud-credentials";

afterEach(() => vi.unstubAllGlobals());

describe("an Azure reasoning model under a name of its own", () => {
    it("is asked again with max_completion_tokens", async () => {
        const bodies: Record<string, unknown>[] = [];
        vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
            const body = JSON.parse(String(init.body)) as Record<string, unknown>;
            bodies.push(body);
            if (body.max_tokens !== undefined)
                return Response.json(
                    { error: { message: "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead." } },
                    { status: 400 }
                );
            return Response.json({
                choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }]
            });
        });
        const secret = writeCloudSecret(
            cloudCredentialSchema.parse({
                provider: "azure",
                method: "key",
                endpoint: "https://e2e.openai.azure.com",
                apiKey: "fixture-key",
                deployments: ["my-brain"]
            })
        );
        const out = await generateText({ model: cloudLanguageModel(secret, "my-brain"), prompt: "hi", maxOutputTokens: 9 });
        expect(out.text).toBe("ok");
        expect(bodies.at(-1)).toMatchObject({ max_completion_tokens: 9 });
    });
});
