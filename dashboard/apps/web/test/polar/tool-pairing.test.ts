/**
 * BUG-0097: a Polar chat stored with a tool call and no result - a turn
 * stopped mid-tool - was refused on every later turn ("Tool results are
 * missing for tool calls ..."), by the SDK before any provider was asked.
 * The history is now repaired on the way out: the call is answered as
 * interrupted, and the chat answers again.
 */

import { describe, expect, it, vi } from "vitest";
import { INTERRUPTED_RESULT, withPairedToolCalls } from "@/lib/polar/tool-pairing";
import { convertToModelMessages, generateText, type ModelMessage, type UIMessage } from "ai";

function fakeModel() {
    const seen: unknown[] = [];
    const answer = async (options: { prompt: unknown }) => {
        seen.push(options.prompt);
        return {
            content: [{ type: "text", text: "answered" }],
            finishReason: { unified: "stop", raw: "stop" },
            usage: {
                inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 1, text: 1, reasoning: 0 }
            },
            warnings: []
        };
    };
    return {
        seen,
        model: {
            specificationVersion: "v4",
            provider: "test.chat",
            modelId: "test",
            supportedUrls: {},
            doGenerate: vi.fn(answer),
            doStream: vi.fn(answer)
        } as never
    };
}

/** A conversation whose second answer stopped after asking for a tool. */
const stored: UIMessage[] = [
    { id: "u1", role: "user", parts: [{ type: "text", text: "what is the weather" }] },
    {
        id: "a1",
        role: "assistant",
        parts: [
            { type: "step-start" },
            {
                type: "tool-weather",
                toolCallId: "call_dangling",
                state: "input-available",
                input: { city: "Madrid" }
            } as never
        ]
    },
    { id: "u2", role: "user", parts: [{ type: "text", text: "hello?" }] }
];

describe("a stored tool call with no result", () => {
    it("is refused as stored, and answers once repaired", async () => {
        const messages = await convertToModelMessages(stored);
        const { model, seen } = fakeModel();
        await expect(generateText({ model, messages, maxRetries: 0 })).rejects.toThrow(/missing for tool call/);
        const answer = await generateText({ model, messages: withPairedToolCalls(messages), maxRetries: 0 });
        expect(answer.text).toBe("answered");
        const sent = JSON.stringify(seen.at(-1));
        expect(sent).toContain("call_dangling");
        expect(sent).toContain(INTERRUPTED_RESULT);
    });

    it("leaves a paired history as it is", () => {
        const messages: ModelMessage[] = [
            { role: "user", content: "hi" },
            { role: "assistant", content: [{ type: "tool-call", toolCallId: "c1", toolName: "t", input: {} }] },
            {
                role: "tool",
                content: [{ type: "tool-result", toolCallId: "c1", toolName: "t", output: { type: "text", value: "ok" } }]
            }
        ];
        expect(withPairedToolCalls(messages)).toBe(messages);
    });

    it("moves a stray result back beside its call, drops an orphan and a provider call with no result", () => {
        const messages: ModelMessage[] = [
            { role: "user", content: "hi" },
            {
                role: "assistant",
                content: [
                    { type: "tool-call", toolCallId: "c1", toolName: "t", input: {} },
                    { type: "tool-call", toolCallId: "s1", toolName: "web_search", input: {}, providerExecuted: true }
                ]
            },
            { role: "user", content: "again" },
            {
                role: "tool",
                content: [
                    { type: "tool-result", toolCallId: "c1", toolName: "t", output: { type: "text", value: "ok" } },
                    { type: "tool-result", toolCallId: "ghost", toolName: "t", output: { type: "text", value: "?" } }
                ]
            }
        ];
        const repaired = withPairedToolCalls(messages);
        expect(repaired).toEqual([
            { role: "user", content: "hi" },
            { role: "assistant", content: [{ type: "tool-call", toolCallId: "c1", toolName: "t", input: {} }] },
            {
                role: "tool",
                content: [{ type: "tool-result", toolCallId: "c1", toolName: "t", output: { type: "text", value: "ok" } }]
            },
            { role: "user", content: "again" }
        ]);
        expect(withPairedToolCalls(repaired)).toBe(repaired);
    });
});

describe("a call whose approval was just answered", () => {
    const asked: ModelMessage[] = [
        { role: "user", content: "off" },
        {
            role: "assistant",
            content: [
                { type: "tool-call", toolCallId: "read", toolName: "t", input: {} },
                { type: "tool-call", toolCallId: "write", toolName: "t", input: {} },
                { type: "tool-approval-request", approvalId: "ap", toolCallId: "write" }
            ]
        }
    ];
    const read = { type: "tool-result", toolCallId: "read", toolName: "t", output: { type: "text", value: "on" } } as const;
    const yes = { type: "tool-approval-response", approvalId: "ap", approved: true } as const;

    it("is left without a result, so the SDK runs it", () => {
        const messages: ModelMessage[] = [...asked, { role: "tool", content: [read, yes] }];
        expect(withPairedToolCalls(messages)).toBe(messages);
    });

    it("is left so while another call beside it is repaired", () => {
        const repaired = withPairedToolCalls<ModelMessage>([...asked, { role: "tool", content: [yes] }]);
        const results = repaired.flatMap((message) =>
            message.role === "tool" ? message.content.filter((part) => part.type === "tool-result") : []
        );
        expect(results.map((part) => part.toolCallId)).toEqual(["read"]);
    });

    it("is answered as interrupted once the conversation has moved past it", () => {
        const repaired = withPairedToolCalls<ModelMessage>([
            ...asked,
            { role: "tool", content: [read, yes] },
            { role: "user", content: "never mind" }
        ]);
        expect(JSON.stringify(repaired[2])).toContain(INTERRUPTED_RESULT);
    });
});
