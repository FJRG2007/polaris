/**
 * The prompt cache across turns: what a provider was sent during one turn is
 * the byte-identical start of what it is sent on the next, on every wire,
 * reasoning, item ids and rewritten tool ids included - and another model's
 * history is still fitted.
 */

import { describe, expect, it } from "vitest";
import { createOpenAI } from "@ai-sdk/openai";
import { createMistral } from "@ai-sdk/mistral";
import { createAnthropic } from "@ai-sdk/anthropic";
import * as fit from "@/lib/polar/router/history-fit";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModelV4, LanguageModelV4Prompt } from "@ai-sdk/provider";

const AT = Date.UTC(2027, 0, 1);

type Fetch = typeof fetch;

interface Wire {
    readonly provider: string;
    readonly model: string;
    readonly items: string;
    readonly build: (fetch: Fetch) => LanguageModelV4;
}

const WIRES: Record<string, Wire> = {
    "Anthropic Messages": {
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        items: "messages",
        build: (fetch) => createAnthropic({ apiKey: "k", fetch })("claude-sonnet-4-5")
    },
    "OpenAI Responses": {
        provider: "openai",
        model: "gpt-5",
        items: "input",
        build: (fetch) => createOpenAI({ apiKey: "k", fetch }).responses("gpt-5")
    },
    "Chat Completions": {
        provider: "groq",
        model: "gpt-oss-120b",
        items: "messages",
        build: (fetch) =>
            createOpenAICompatible({ name: "groq", apiKey: "k", baseURL: "https://example.test/v1", fetch })(
                "gpt-oss-120b"
            )
    },
    Gemini: {
        provider: "google-ai",
        model: "gemini-2.5-pro",
        items: "contents",
        build: (fetch) => createGoogleGenerativeAI({ apiKey: "k", fetch })("gemini-2.5-pro")
    },
    "Bedrock Converse": {
        provider: "amazon-bedrock",
        model: "anthropic.claude-sonnet-4-5",
        items: "messages",
        build: (fetch) =>
            createAmazonBedrock({ apiKey: "k", region: "us-east-1", fetch })("anthropic.claude-sonnet-4-5")
    },
    Mistral: {
        provider: "mistral",
        model: "mistral-large-latest",
        items: "messages",
        build: (fetch) => createMistral({ apiKey: "k", fetch })("mistral-large-latest")
    }
};

/** One turn as it is stored: signed reasoning, an item id, a tool call, all
 *  marked with who wrote them, under an id some wires rewrite. */
function turn(wire: Wire, callId = "functions.list:0"): { step: LanguageModelV4Prompt; next: LanguageModelV4Prompt } {
    const mark = { polaris: { ...fit.originOf(wire.provider, wire.model, "key-1", AT) } };
    const step: LanguageModelV4Prompt = [
        { role: "user", content: [{ type: "text", text: "Which files changed?" }] },
        {
            role: "assistant",
            content: [
                {
                    type: "reasoning",
                    text: "Look first.",
                    providerOptions: {
                        ...mark,
                        anthropic: { signature: "sig" },
                        bedrock: { signature: "sig" },
                        openai: { itemId: "rs_1", reasoningEncryptedContent: "enc" }
                    }
                },
                {
                    type: "tool-call",
                    toolCallId: callId,
                    toolName: "list",
                    input: {},
                    providerOptions: { ...mark, openai: { itemId: "fc_1" }, google: { thoughtSignature: "sig" } }
                }
            ]
        },
        {
            role: "tool",
            content: [
                {
                    type: "tool-result",
                    toolCallId: callId,
                    toolName: "list",
                    output: { type: "json", value: { files: ["a.ts"] } }
                }
            ]
        }
    ];
    const next: LanguageModelV4Prompt = [
        ...step,
        {
            role: "assistant",
            content: [{ type: "text", text: "a.ts changed.", providerOptions: { ...mark, openai: { itemId: "msg_1" } } }]
        },
        { role: "user", content: [{ type: "text", text: "And when?" }] }
    ];
    return { step, next };
}

/** The request body the wire's own package writes for `prompt`. */
async function sent(wire: Wire, prompt: LanguageModelV4Prompt): Promise<unknown[]> {
    let body: Record<string, unknown> = {};
    const model = wire.build((async (_url: unknown, init?: RequestInit) => {
        body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response("{}", { status: 400, headers: { "content-type": "application/json" } });
    }) as Fetch);
    const fitted = fit.fitHistory(prompt, wire.provider, wire.model, { keyId: "key-1", at: AT + 60_000 });
    // Bedrock drops the earlier calls of a request that offers no tools.
    const tools = [{ type: "function" as const, name: "list", inputSchema: { type: "object" as const } }];
    await Promise.resolve(model.doGenerate({ prompt: fitted, tools })).catch(() => undefined);
    return body[wire.items] as unknown[];
}

describe("the cached prefix from one turn to the next", () => {
    for (const [name, wire] of Object.entries(WIRES)) {
        it(`${name}: the earlier turn is sent byte for byte as it was`, async () => {
            const { step, next } = turn(wire);
            const first = await sent(wire, step);
            const second = await sent(wire, next);
            expect(first.length).toBeGreaterThan(0);
            const prefix = second.slice(0, first.length).map((item) => JSON.stringify(item));
            // Chat Completions sends earlier reasoning to nobody, so the turn in
            // progress is the one place it can differ.
            const expected = first.map((item) => JSON.stringify(item));
            if (wire.provider === "groq" || wire.provider === "mistral") {
                expect(prefix.join()).not.toContain("Look first.");
                expect(prefix[0]).toBe(expected[0]);
                expect(prefix.at(-1)).toBe(expected.at(-1));
            } else expect(prefix).toEqual(expected);
        });
    }

    it("keeps the item references and the reasoning of the same model and key", () => {
        const { next } = turn(WIRES["OpenAI Responses"]!, "call_1");
        expect(fit.fitHistory(next, "openai", "gpt-5", { keyId: "key-1", at: AT })).toBe(next);
        expect(fit.fitHistory(next, "openai", "gpt-5-2027-01-01", { keyId: "key-1", at: AT })).toBe(next);
    });

    it("strips them for another key, another model family and after the items expire", () => {
        const { next } = turn(WIRES["OpenAI Responses"]!);
        for (const asked of [
            fit.fitHistory(next, "openai", "gpt-5", { keyId: "key-2", at: AT }),
            fit.fitHistory(next, "openai", "gpt-5-mini", { keyId: "key-1", at: AT }),
            fit.fitHistory(next, "openai", "gpt-5", { keyId: "key-1", at: AT + 40 * 86_400_000 })
        ]) {
            expect(JSON.stringify(asked)).not.toContain('"itemId"');
            expect(JSON.stringify(asked)).not.toContain("Look first.");
        }
    });

    it("marks an answer's parts, and a delta only when it has metadata of its own", () => {
        const origin = fit.originOf("anthropic", "claude-sonnet-4-5", "key-1", AT);
        expect(fit.stamped({ type: "reasoning-start" }, origin)).toHaveProperty("providerMetadata.polaris");
        expect(
            fit.stamped({ type: "reasoning-delta", providerMetadata: { anthropic: { signature: "s" } } }, origin)
        ).toHaveProperty("providerMetadata.polaris");
        expect(fit.stamped({ type: "text-delta" }, origin)).toEqual({ type: "text-delta" });
    });
});
