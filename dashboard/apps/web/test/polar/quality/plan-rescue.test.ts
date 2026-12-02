/**
 * Every planned step reads tool calls written as text back into real ones,
 * after its control markup is out: a model that thinks in `<think>` and then
 * writes a Hermes call answers with its thinking and a real call.
 */

import { describe, expect, it, vi } from "vitest";
import { streamText, jsonSchema, tool } from "ai";
import type { LanguageModelV4 } from "@/lib/polar/credit";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/session", () => ({ requireUser: vi.fn(), getSession: vi.fn() }));

const { plannedStep } = await import("@/lib/polar/router/plan");

function writer(text: string): LanguageModelV4 {
    return {
        specificationVersion: "v4",
        provider: "test",
        modelId: "qwen",
        supportedUrls: {},
        async doGenerate() {
            throw new Error("unused");
        },
        async doStream() {
            return {
                stream: new ReadableStream({
                    start(controller) {
                        controller.enqueue({ type: "stream-start", warnings: [] });
                        controller.enqueue({ type: "text-start", id: "t" });
                        for (const piece of text.match(/[\s\S]{1,7}/g) ?? []) controller.enqueue({ type: "text-delta", id: "t", delta: piece });
                        controller.enqueue({ type: "text-end", id: "t" });
                        controller.enqueue({
                            type: "finish",
                            usage: {
                                inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
                                outputTokens: { total: 1, text: 1, reasoning: undefined }
                            },
                            finishReason: { unified: "stop", raw: "stop" }
                        });
                        controller.close();
                    }
                })
            };
        }
    };
}

describe("a planned step", () => {
    it("answers a call written as text with a real call the SDK runs", async () => {
        const option = { provider: "groq", providerName: "Groq", model: "qwen", name: "Qwen", reasoning: false, attachment: false, contextTokens: 32_000, providerContextTokens: null, costInput: null, costOutput: null, inputs: [], releaseDate: null };
        const step = plannedStep(
            { option, credentials: [], build: () => writer('<think>Need the weather.</think><tool_call>{"name": "weather", "arguments": {"city": "Bern"}}</tool_call>') },
            { provider: "groq", source: "own", secret: "k", baseUrl: null, gatewayModel: null }
        );
        const ran = vi.fn(async ({ city }: { city: string }) => `cold in ${city}`);
        const result = streamText({
            model: step.model(),
            prompt: "weather in Bern?",
            tools: {
                weather: tool({
                    inputSchema: jsonSchema<{ city: string }>({ type: "object", properties: { city: { type: "string" } }, required: ["city"] }),
                    execute: ran
                })
            }
        });
        let text = "";
        let reasoning = "";
        for await (const part of result.fullStream) {
            if (part.type === "text-delta") text += part.text;
            if (part.type === "reasoning-delta") reasoning += part.text;
        }
        expect(ran).toHaveBeenCalledWith({ city: "Bern" }, expect.anything());
        expect(reasoning).toBe("Need the weather.");
        expect(text).not.toContain("tool_call");
        expect(await result.finishReason).toBe("tool-calls");
    });
});
