/**
 * Venice AI, as Polar calls it and as Polar reads its refusals: the request
 * goes to its OpenAI-compatible endpoint with the key as a Bearer token and
 * the model id as Venice lists it, and each refusal Venice documents
 * (docs.venice.ai/api-reference/error-codes) becomes the sentence that says
 * what to do about it, with Venice's own words beside it and never a key.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/polar/access", () => ({
    polarAccessFor: async () => ({ use: true, spend: false }),
    polarKeySources: async () => new Map(),
    polarCredentialFor: async () => null,
    polarCredentialsFor: async () => []
}));
vi.mock("@/lib/agents/model-catalog", () => ({ listCatalogModels: async () => [] }));

const { languageModel } = await import("@/lib/polar/models");
const { classifyProviderFailure, providerSaid } = await import("@/lib/polar/provider-failure");
const { providerError } = await import("@/lib/polar/compat/errors");

const KEY = "fixture-venice-key";
const credential = { provider: "venice", source: "own" as const, secret: KEY, baseUrl: null, gatewayModel: null };

afterEach(() => vi.unstubAllGlobals());

/** A refusal as the AI SDK throws it: the status and Venice's body. */
function refusal(status: number, body: unknown) {
    return Object.assign(new Error("refused"), {
        statusCode: status,
        responseBody: typeof body === "string" ? body : JSON.stringify(body)
    });
}

describe("the request Polar sends Venice", () => {
    it("goes to /api/v1/chat/completions with the key as a Bearer token and Venice's own model id", async () => {
        const sent: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
        vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
            sent.push({
                url: String(input),
                headers: init?.headers as Record<string, string>,
                body: JSON.parse(String(init?.body))
            });
            return new Response(JSON.stringify({ error: "Authentication failed" }), {
                status: 401,
                headers: { "content-type": "application/json" }
            });
        });
        const model = languageModel(credential, "z-ai-glm-5-3-flash");
        const failed = await model
            .doStream({ prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }] } as never)
            .catch((error: unknown) => error);
        expect(sent).toHaveLength(1);
        expect(sent[0]!.url).toBe("https://api.venice.ai/api/v1/chat/completions");
        expect(sent[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
        // The id goes as Venice lists it: no `venice/` prefix, no rewrite.
        expect(sent[0]!.body).toMatchObject({ model: "z-ai-glm-5-3-flash", stream: true });
        expect(sent[0]!.body.messages).toEqual([{ role: "user", content: "hi" }]);
        expect(classifyProviderFailure(failed).kind).toBe("key");
    });
});

describe("Venice's refusals", () => {
    const cases: Array<[string, number, unknown, string]> = [
        ["a key Venice does not accept", 401, { error: "Authentication failed" }, "key"],
        ["an inactive key", 401, { error: "Inactive key", code: "AUTHENTICATION_FAILED_INACTIVE_KEY" }, "key"],
        [
            "no balance on the account",
            402,
            { error: "Insufficient USD or Diem balance to complete request. Visit https://venice.ai/settings/api to add credits." },
            "credit"
        ],
        ["the key's own spend ceiling", 402, { error: "Spend limit reached", code: "API_KEY_USD_SPEND_LIMIT_EXCEEDED" }, "credit"],
        // What Venice answers a call that carried no key: its wallet offer, not
        // an account out of credit.
        ["no key sent at all", 402, { x402Version: 2, error: "Authentication required" }, "key"],
        ["a model only its paid plan has", 401, { error: "This model is only available to Pro users" }, "paid"],
        ["an id Venice does not have", 404, { error: "Specified model not found" }, "model"],
        ["a model that is not a chat model", 400, { error: "The model `tts-kokoro` doesn't support this endpoint" }, "model"],
        ["a model overloaded for everybody", 429, { error: "Model overloaded", code: "MODEL_OVERLOADED" }, "busy"],
        ["its own rate limit", 429, { error: "Rate limit exceeded" }, "rate"],
        ["a model at capacity", 503, { error: "The model is at capacity" }, "busy"],
        ["inference that failed", 500, { error: "Inference processing failed" }, "down"]
    ];
    for (const [what, status, body, kind] of cases) {
        it(`reads ${what} as ${kind}`, () => {
            expect(classifyProviderFailure(refusal(status, body)).kind).toBe(kind);
        });
    }

    it("keeps Venice's own sentence for the reader, and only the sentence", () => {
        const error = refusal(402, {
            error: "Insufficient USD or Diem balance to complete request. Visit https://venice.ai/settings/api to add credits.",
            refunded: true
        });
        expect(providerSaid(error)).toBe(
            "Insufficient USD or Diem balance to complete request. Visit https://venice.ai/settings/api to add credits."
        );
    });

    it("never repeats a key or a token in what it shows", () => {
        const said = providerSaid(refusal(401, { error: `Key sk-abcdef1234567890 and Bearer ${KEY} rejected` }));
        expect(said).not.toContain("sk-abcdef1234567890");
        expect(said).not.toContain(KEY);
        expect(said).toContain("[redacted]");
    });

    it("names the model that refused on the compatible API, without forwarding the provider's body", () => {
        const error = refusal(402, { error: "Insufficient USD or Diem balance to complete request." });
        const named = providerError(error, { provider: "Venice AI", model: "GLM 5.3 Flash" });
        expect(named.type).toBe("billing_error");
        expect(named.message).toBe("Venice AI (GLM 5.3 Flash): The model provider's account has no credit left for this model.");
        // Without a model, as before.
        expect(providerError(error).message).toBe("The model provider's account has no credit left for this model.");
    });
});
