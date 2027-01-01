/**
 * Rotation reads each provider's refusals right: one fixture per documented
 * error body (status and code from the provider's own error page), and the
 * request differences each family is sent with.
 */

import { describe, expect, it } from "vitest";
import { classifyProviderFailure, type FailureKind } from "../../src/lib/polar/provider-failure";
import { familiesOf, sanitizeChatBody } from "../../src/lib/polar/quality/provider-request";

const refusal = (statusCode: number, body: unknown) => ({
    statusCode,
    responseBody: JSON.stringify(body),
    message: "refused"
});

const merge = "https://docs.merge.dev/merge-gateway/errors";
const salad = "https://docs.salad.com/ai-gateway/reference/errors";
const sail = "https://docs.sailresearch.com/rate-limits";
const comet = "https://apidoc.cometapi.com/errors/error-codes-handling";

// provider, case, documentation, status, body, what rotation must read.
const ERRORS: ReadonlyArray<[string, string, string, number, unknown, FailureKind]> = [
    ["merge-gateway", "no credit", merge, 402, { error: { type: "budget_exceeded", code: "budget_exceeded", source: "gateway", provider: null } }, "credit"],
    ["merge-gateway", "model gone", merge, 404, { error: { type: "not_found_error", code: "model_not_found", source: "gateway", provider: null } }, "model"],
    ["merge-gateway", "key rate limit", merge, 429, { error: { type: "rate_limit_error", message: "Rate limit reached" } }, "rate"],
    ["merge-gateway", "vendor throttled", merge, 429, { error: { type: "rate_limit_error", source: "provider", provider: "openai" } }, "busy"],
    ["salad-cloud", "no credit", salad, 402, { error: { code: "credits_exhausted" } }, "credit"],
    ["salad-cloud", "no access", salad, 403, { error: { code: "no_access" } }, "key"],
    ["sail", "rate limited", sail, 429, {}, "rate"],
    ["sail", "no capacity", sail, 503, {}, "busy"],
    ["cometapi", "rate limited", comet, 429, { error: { type: "comet_api_error", code: "" } }, "rate"],
    ["cometapi", "bad key", comet, 401, { error: { type: "comet_api_error", code: "" } }, "key"]
];

describe("documented refusals", () => {
    it.each(ERRORS)("%s: %s (%s)", (_provider, _case, _docs, status, body, kind) => {
        expect(classifyProviderFailure(refusal(status, body)).kind).toBe(kind);
    });
});

describe("request differences", () => {
    // provider, address, what it is sent as.
    const FAMILIES: ReadonlyArray<[string, string, readonly string[]]> = [
        ["nvidia", "https://integrate.api.nvidia.com/v1", ["parallel-off"]],
        ["mistral", "https://api.mistral.ai/v1", ["mistral", "strict-messages"]],
        ["groq", "https://api.groq.com/openai/v1", ["nameless-messages", "strict-messages"]],
        ["cerebras", "https://api.cerebras.ai/v1", ["strict-messages", "tools-or-format"]],
        ["openai", "https://api.openai.com/v1", []]
    ];

    it.each(FAMILIES)("%s", (provider, url, families) => {
        expect([...familiesOf(provider, url)].sort()).toEqual([...families].sort());
    });

    it("renames the output cap for OpenAI's reasoning models only", () => {
        const none = new Set<never>();
        expect(sanitizeChatBody({ model: "gpt-5.1", max_tokens: 5 }, none)).toEqual({ model: "gpt-5.1", max_completion_tokens: 5 });
        expect(sanitizeChatBody({ model: "glm-5", max_tokens: 5 }, none)).toEqual({ model: "glm-5", max_tokens: 5 });
    });
});
