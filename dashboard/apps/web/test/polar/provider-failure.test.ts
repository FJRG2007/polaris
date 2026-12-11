/**
 * A provider's refusal, put in words somebody can act on.
 *
 * The cases are the answers providers actually give: Cerebras's 402 that
 * started this, OpenAI's quota 429, Anthropic's low-balance 400, a revoked key,
 * a retired model and an outage. The body is read to tell them apart and must
 * never come back out.
 */

import { describe, expect, it } from "vitest";
import { standIn } from "@/components/polar/polar-failure";
import {
    classifyProviderFailure,
    decodeLooseFailure,
    decodePolarFailure,
    encodePolarFailure,
    failureLogLine,
    keepStoredFailures,
    refusalLogLine,
    scrubbedBody,
    messageFailure,
    withoutFailures,
    type PolarFailure
} from "@/lib/polar/provider-failure";
import type { UIMessage } from "ai";

/** The shape the AI SDK's APICallError carries. */
function callError(statusCode: number, responseBody = ""): Error {
    return Object.assign(new Error(`status ${statusCode}`), { statusCode, responseBody });
}

describe("classifyProviderFailure", () => {
    it("reads Cerebras's 402 as out of credit", () => {
        const body = JSON.stringify({
            type: "payment_required_error",
            message: "Visit your billing tab"
        });
        expect(classifyProviderFailure(callError(402, body))).toEqual({
            kind: "credit",
            status: 402
        });
    });

    it("reads a quota 429 as out of credit, not as a rate limit", () => {
        const body = JSON.stringify({ error: { code: "insufficient_quota" } });
        expect(classifyProviderFailure(callError(429, body)).kind).toBe("credit");
    });

    it("reads a low balance said with a 400 as out of credit", () => {
        expect(classifyProviderFailure(callError(400, "Your credit balance is too low")).kind).toBe(
            "credit"
        );
    });

    it("reads a content-policy refusal as the conversation's, not the key's", () => {
        const said = {
            error: { message: "This request cannot be served under the free-tier content policy." }
        };
        expect(classifyProviderFailure(callError(403, JSON.stringify(said))).kind).toBe("content");
        const coded = {
            error: { code: "permission_denied", message: "Blocked by our content filter." }
        };
        expect(classifyProviderFailure(callError(403, JSON.stringify(coded))).kind).toBe("content");
        // A plain refused key still reads as one.
        expect(
            classifyProviderFailure(
                callError(
                    403,
                    JSON.stringify({
                        error: { code: "permission_denied", message: "Key revoked." }
                    })
                )
            ).kind
        ).toBe("key");
    });

    it("reads 401 and 403 as a key problem", () => {
        expect(classifyProviderFailure(callError(401)).kind).toBe("key");
        expect(classifyProviderFailure(callError(403)).kind).toBe("key");
    });

    it("reads a plain 429 as a rate limit", () => {
        expect(classifyProviderFailure(callError(429, "rate limit exceeded")).kind).toBe("rate");
    });

    it("reads 5xx as the provider being down, and 503 or 529 as overloaded", () => {
        expect(classifyProviderFailure(callError(500)).kind).toBe("down");
        expect(classifyProviderFailure(callError(502)).kind).toBe("down");
        expect(classifyProviderFailure(callError(503)).kind).toBe("busy");
        expect(classifyProviderFailure(callError(529)).kind).toBe("busy");
    });

    it("reads a retired model as model not found", () => {
        expect(classifyProviderFailure(callError(404)).kind).toBe("model");
        expect(classifyProviderFailure(callError(400, '{"code":"model_not_found"}')).kind).toBe(
            "model"
        );
    });

    it("finds the status inside a retry that gave up", () => {
        const retry = Object.assign(new Error("Failed after 3 attempts"), {
            lastError: callError(402)
        });
        expect(classifyProviderFailure(retry).kind).toBe("credit");
    });

    it("calls anything that is not a provider's answer other", () => {
        expect(classifyProviderFailure(new Error("socket hang up"))).toEqual({
            kind: "other",
            status: null
        });
        expect(classifyProviderFailure("nope")).toEqual({ kind: "other", status: null });
    });
});

const failure: PolarFailure = {
    code: "provider",
    kind: "credit",
    provider: "Cerebras",
    slug: "cerebras",
    payer: "instance"
};

describe("the failure the stream carries", () => {
    it("round-trips, and carries nothing of the provider's body", () => {
        const text = encodePolarFailure(failure);
        expect(decodePolarFailure(text)).toEqual(failure);
        expect(text).not.toMatch(/billing tab/);
    });

    it("is null for an older build's bare code or garbage", () => {
        expect(decodePolarFailure("polar_failed")).toBeNull();
        expect(decodePolarFailure('{"code":"provider","kind":"exploded"}')).toBeNull();
        expect(decodePolarFailure(undefined)).toBeNull();
    });

    it("reads a send refused because the chat is still answering", () => {
        expect(decodeLooseFailure('{"error":"running"}')).toEqual({ code: "running" });
        expect(decodeLooseFailure('{"error":"view_as"}')).toBeNull();
        expect(decodeLooseFailure("polar_failed")).toBeNull();
    });

    it("logs one line with no body", () => {
        const line = failureLogLine("a turn", "Cerebras", { kind: "credit", status: 402 });
        expect(line).toBe("polar: a turn failed at Cerebras (402, credit)");
        expect(line).not.toContain("\n");
    });
});

const providers = [
    {
        provider: "cerebras",
        name: "Cerebras",
        payers: [],
        models: [
            { provider: "cerebras", model: "llama-a", name: "Llama A", reasoning: false },
            { provider: "cerebras", model: "llama-b", name: "Llama B", reasoning: false }
        ]
    },
    {
        provider: "anthropic",
        name: "Anthropic",
        payers: [],
        models: [{ provider: "anthropic", model: "claude-x", name: "Claude X", reasoning: true }]
    }
] as never;

describe("standIn", () => {
    it("offers another provider when the key's account is out of credit", () => {
        expect(standIn(failure, "llama-a", providers)?.model).toBe("claude-x");
    });

    it("offers another model of the same provider when only the model is gone", () => {
        expect(standIn({ ...failure, kind: "model" }, "llama-a", providers)?.model).toBe("llama-b");
    });

    it("offers another free model of the same provider when a pinned free one is busy", () => {
        const free = [
            {
                provider: "openrouter",
                name: "OpenRouter",
                payers: [],
                models: [
                    { provider: "openrouter", model: "paid/x", name: "Paid X", reasoning: false },
                    { provider: "openrouter", model: "a/b:free", name: "A", reasoning: false },
                    { provider: "openrouter", model: "c/d:free", name: "C", reasoning: false }
                ]
            }
        ] as never;
        const busy = { ...failure, kind: "busy" as const, slug: "openrouter" };
        expect(standIn(busy, "a/b:free", free)?.model).toBe("c/d:free");
        expect(standIn(busy, "paid/x", free)?.model).toBe("a/b:free");
    });

    it("offers nothing when no other provider can serve", () => {
        expect(standIn(failure, "llama-a", [(providers as unknown[])[0]] as never)).toBeNull();
    });
});

describe("a failure kept in the conversation", () => {
    const limit = {
        type: "data-polar-failure",
        data: { code: "usage_limit", used: 5, amount: 4, period: "week" }
    } as UIMessage["parts"][number];
    const words = { type: "text", text: "Half an answer" } as UIMessage["parts"][number];

    it("reads back what was stored, and nothing that no longer reads", () => {
        expect(messageFailure({ id: "a", role: "assistant", parts: [words, limit] })).toEqual({
            code: "usage_limit",
            used: 5,
            amount: 4,
            period: "week"
        });
        const broken = { type: "data-polar-failure", data: { code: "usage_limit" } };
        expect(messageFailure({ id: "a", role: "assistant", parts: [broken as never] })).toBeNull();
    });

    it("never reaches the model, and an answer that was only a failure goes with it", () => {
        const messages: UIMessage[] = [
            { id: "u", role: "user", parts: [words] },
            { id: "a1", role: "assistant", parts: [{ type: "step-start" }, limit] },
            { id: "a2", role: "assistant", parts: [words, limit] }
        ];
        expect(withoutFailures(messages)).toEqual([
            messages[0],
            { id: "a2", role: "assistant", parts: [words] }
        ]);
    });

    it("leaves out a message refused for its content, so the next one is answered, but never the one asked now", () => {
        const refusal = (kind: string, said?: string) =>
            ({
                type: "data-polar-failure",
                data: {
                    code: "provider",
                    kind,
                    provider: "Kitani",
                    slug: "kitani",
                    status: 403,
                    payer: "own",
                    ...(said ? { said } : {})
                }
            }) as UIMessage["parts"][number];
        const text = (value: string) =>
            ({ type: "text", text: value }) as UIMessage["parts"][number];
        const messages: UIMessage[] = [
            { id: "u1", role: "user", parts: [text("hello")] },
            { id: "a1", role: "assistant", parts: [text("Hi")] },
            { id: "u2", role: "user", parts: [text("refused question")] },
            { id: "a2", role: "assistant", parts: [refusal("content")] },
            // Stored before `content` existed: read from the provider's own words.
            { id: "u3", role: "user", parts: [text("how are you")] },
            {
                id: "a3",
                role: "assistant",
                parts: [
                    refusal(
                        "key",
                        "This request cannot be served under the free-tier content policy."
                    )
                ]
            },
            { id: "u4", role: "user", parts: [text("still there?")] }
        ];
        expect(withoutFailures(messages).map((message) => message.id)).toEqual(["u1", "a1", "u4"]);
        // The newest message is the one being asked: kept even when its own answer was refused.
        expect(withoutFailures(messages.slice(0, 4)).map((message) => message.id)).toEqual([
            "u1",
            "a1",
            "u2"
        ]);
        // A key that is really refused leaves the conversation as it was.
        const keyed: UIMessage[] = [
            messages[0]!,
            { id: "a", role: "assistant", parts: [refusal("key", "Invalid API key.")] },
            messages[6]!
        ];
        expect(withoutFailures(keyed).map((message) => message.id)).toEqual(["u1", "u4"]);
        // Another kind that merely mentions a policy is not a content refusal.
        const limited: UIMessage[] = [
            messages[0]!,
            {
                id: "a",
                role: "assistant",
                parts: [refusal("rate", "Rate limited under our usage policy.")]
            },
            messages[6]!
        ];
        expect(withoutFailures(limited).map((message) => message.id)).toEqual(["u1", "u4"]);
    });

    it("survives a later turn re-sending the answer without it", () => {
        expect(keepStoredFailures([words], [words, limit])).toEqual([words, limit]);
        expect(keepStoredFailures([words, limit], [words, limit])).toEqual([words, limit]);
        expect(keepStoredFailures([words], undefined)).toEqual([words]);
    });
});

describe("a key that is not set up, a log that keeps no secret, a turn that tried many", () => {
    it("reads Anthropic's missing workspace header as the key's, so the turn routes on", () => {
        const body = JSON.stringify({
            type: "error",
            error: {
                type: "invalid_request_error",
                message:
                    "This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header."
            }
        });
        expect(classifyProviderFailure(callError(400, body))).toEqual({ kind: "key", status: 400 });
    });

    it("leaves a malformed request the call's own", () => {
        const body = JSON.stringify({
            error: { message: "'messages.2': property 'reasoning_content' is unsupported" }
        });
        expect(classifyProviderFailure(callError(400, body)).kind).toBe("other");
    });

    it("scrubs keys, ids and emails out of a logged body, and keeps it short", () => {
        const body = JSON.stringify({
            error: {
                message: `key gsk_${"x".repeat(30)} of ops@example.com is ${"over ".repeat(80)}`
            }
        });
        const line = refusalLogLine(
            "groq",
            "llama",
            { kind: "rate", status: 429 },
            callError(429, body)
        );
        expect(line).toContain("polar: groq/llama refused (429, rate)");
        expect(line).not.toContain("gsk_");
        expect(line).not.toContain("example.com");
        expect(scrubbedBody(callError(429, body)).length).toBeLessThanOrEqual(200);
    });

    it("carries every model a turn tried through the stream and back", () => {
        const failure: PolarFailure = {
            code: "provider",
            kind: "credit",
            provider: "Cerebras",
            slug: "cerebras",
            payer: "own",
            tried: [
                { provider: "Mistral", model: "Mistral Large", kind: "key" },
                { provider: "Cerebras", model: "GPT OSS 120B", kind: "credit" }
            ]
        };
        expect(decodePolarFailure(encodePolarFailure(failure))).toEqual(failure);
    });
});
