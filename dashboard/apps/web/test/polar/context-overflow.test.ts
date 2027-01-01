/**
 * A conversation too long for its model, told apart from a rate limit that
 * also counts tokens, and still recognizable to the agent once it has crossed
 * Polaris's own API: the agent compacts on that answer and on no other.
 */

import { describe, expect, it } from "vitest";
import { providerError } from "@/lib/polar/compat/errors";
import { isContextOverflow } from "@/lib/polar/native/model-wire";

const refusal = (status: number, message: string) =>
    Object.assign(new Error("refused"), {
        statusCode: status,
        responseBody: JSON.stringify({ error: { message } })
    });

/** What each provider says, as its API words it. */
const TOO_LONG: Array<[string, string]> = [
    ["Anthropic", "prompt is too long: 213462 tokens > 200000 maximum"],
    [
        "OpenAI",
        "Your input exceeds the context window of this model. Please adjust your input and try again."
    ],
    [
        "Gemini",
        "The input token count (1196265) exceeds the maximum number of tokens allowed (1048575)."
    ],
    ["xAI", "This model's maximum prompt length is 131072 but the request contains 537812 tokens."],
    ["Groq", "Please reduce the length of the messages or completion."],
    ["Copilot", "prompt token count of 140000 exceeds the limit of 128000"],
    ["llama.cpp", "the request exceeds the available context size, try increasing it"],
    ["Bedrock", "Input is too long for requested model."]
];

describe("a conversation too long for its model", () => {
    it.each(TOO_LONG)("is recognized as %s says it", (_name, message) => {
        expect(isContextOverflow(refusal(400, message))).toBe(true);
    });

    it.each(TOO_LONG)(
        "is still recognized after Polaris's API answers for %s",
        (_name, message) => {
            const answered = providerError(refusal(400, message), { provider: "X", model: "y" });
            const seen = Object.assign(new Error(answered.message), {
                statusCode: answered.status
            });
            expect(isContextOverflow(seen)).toBe(true);
            expect(answered.status).toBe(400);
        }
    );

    it.each([
        "Too many tokens, please wait before trying again.",
        "Rate limit reached: too many tokens per minute (TPM). Limit 30000, used 29000.",
        "This request would exceed your organization's rate limit of 30,000 input tokens per minute"
    ])("is not what a rate limit says: %s", (message) => {
        expect(isContextOverflow(refusal(429, message))).toBe(false);
        expect(providerError(refusal(429, message)).type).toBe("rate_limit_error");
    });
});
