/**
 * The gateway's pure translations: Gemini and Ollama requests into AI SDK
 * messages, framing helpers, URL token parsing, transcription formats,
 * embedding input limits and the Gemini model naming.
 */

import { describe, expect, it, vi } from "vitest";

// Only the pure translations are exercised; the credential and store modules
// these files reach are never called.
vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/api-key-auth", () => ({ authenticateApiKey: async () => null }));
vi.mock("@/lib/agents/session-service", () => ({ nativeSessionForToken: async () => null }));
vi.mock("@/lib/polar/access", () => ({ polarAccessFor: async () => ({ use: false }) }));
vi.mock("@/lib/polar/voice", () => ({ polarTranscriber: async () => null, VOICE_PROVIDERS: [] }));
vi.mock("@/lib/polar/models", () => ({ polarModelOptions: async () => [], polarCatalogue: async () => [] }));
import { urlTokenOf } from "@/lib/polar/compat/auth";
import { transcriptionBody, cueTime } from "@/lib/polar/compat/audio";
import { embeddingBody, embeddingInputs } from "@/lib/polar/compat/embeddings";
import { completionMessages, aggregateCompletionText } from "@/lib/polar/compat/completions";
import {
    geminiReasoning,
    geminiSchemaToJson,
    geminiToModelMessages,
    geminiToolChoiceOf,
    responseFormatMessage
} from "@/lib/polar/compat/gemini-request";
import { aggregateGemini, geminiErrorBody, geminiJsonArray } from "@/lib/polar/compat/gemini-stream";
import { geminiModelName, modelIdOf, routedModelId, splitAction } from "@/lib/polar/compat/gemini";
import {
    aggregateOllama,
    imageParts,
    ndjsonLine,
    ollamaModelId,
    ollamaOptions,
    ollamaReasoning,
    ollamaToModelMessages
} from "@/lib/polar/compat/ollama-wire";
import { isLoopbackAddress } from "@/lib/polar/compat/ollama";
import { isCompatError } from "@/lib/polar/compat/errors";

describe("URL tokens in a path", () => {
    it("are read from the gateway's two mounts only", () => {
        expect(urlTokenOf("https://p.test/api/v1/t/plt_abc.def/chat/completions")).toBe("plt_abc.def");
        expect(urlTokenOf("https://p.test/api/ollama/t/plt_abc.def/api/tags")).toBe("plt_abc.def");
        expect(urlTokenOf("https://p.test/api/ollama/t/plt_abc.def")).toBe("plt_abc.def");
        expect(urlTokenOf("https://p.test/api/v1/chat/completions")).toBeNull();
        expect(urlTokenOf("https://p.test/api/polar/t/plt_abc.def/x")).toBeNull();
        expect(urlTokenOf("https://p.test/v1/t/plt_abc.def/x")).toBeNull();
    });
});

describe("the Gemini request", () => {
    it("pairs a function's result with its call, even without ids", () => {
        const messages = geminiToModelMessages({
            systemInstruction: { parts: [{ text: "Be exact." }] },
            contents: [
                { role: "user", parts: [{ text: "Two cities" }] },
                {
                    role: "model",
                    parts: [
                        { functionCall: { name: "weather", args: { city: "A" } } },
                        { functionCall: { name: "weather", args: { city: "B" } } }
                    ]
                },
                {
                    role: "user",
                    parts: [
                        { functionResponse: { name: "weather", response: { c: 1 } } },
                        { functionResponse: { name: "weather", response: { c: 2 } } }
                    ]
                }
            ]
        });
        expect(messages[0]).toEqual({ role: "system", content: "Be exact." });
        const calls = (messages[2]!.content as { toolCallId: string }[]).map((part) => part.toolCallId);
        const results = (messages[3]!.content as { toolCallId: string; output: unknown }[]);
        expect(results.map((part) => part.toolCallId)).toEqual(calls);
        expect(new Set(calls).size).toBe(2);
        expect(results[0]!.output).toEqual({ type: "json", value: { c: 1 } });
    });

    it("reads inline images, keeps thoughts out of a user turn, and reads a model's thoughts as reasoning", () => {
        const messages = geminiToModelMessages({
            contents: [
                { role: "user", parts: [{ text: "Look" }, { inlineData: { mimeType: "image/png", data: "iVBOR" } }, { text: "hidden", thought: true }] },
                { role: "model", parts: [{ text: "pondering", thought: true }, { text: "A cat." }] }
            ]
        });
        expect(messages[0]).toEqual({
            role: "user",
            content: [
                { type: "text", text: "Look" },
                { type: "image", image: "iVBOR", mediaType: "image/png" }
            ]
        });
        expect(messages[1]).toEqual({
            role: "assistant",
            content: [
                { type: "reasoning", text: "pondering" },
                { type: "text", text: "A cat." }
            ]
        });
    });

    it("turns Gemini's schema into JSON Schema", () => {
        expect(
            geminiSchemaToJson({
                type: "OBJECT",
                propertyOrdering: ["a"],
                properties: { a: { type: "STRING", nullable: true }, b: { type: "ARRAY", items: { type: "INTEGER" } } }
            })
        ).toEqual({
            type: "object",
            properties: { a: { type: ["string", "null"] }, b: { type: "array", items: { type: "integer" } } }
        });
    });

    it("reads the calling mode and the thinking budget", () => {
        expect(geminiToolChoiceOf({ functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["f"] } })).toEqual({ type: "tool", toolName: "f" });
        expect(geminiToolChoiceOf({ functionCallingConfig: { mode: "ANY" } })).toBe("required");
        expect(geminiToolChoiceOf({ functionCallingConfig: { mode: "NONE" } })).toBe("none");
        expect(geminiReasoning({ thinkingConfig: { thinkingBudget: 0 } })).toBe("none");
        expect(geminiReasoning({ thinkingConfig: { thinkingBudget: -1 } })).toBeUndefined();
        expect(geminiReasoning({ thinkingConfig: { thinkingLevel: "high" } })).toBe("high");
        expect(responseFormatMessage({ responseMimeType: "application/json", responseSchema: { type: "OBJECT" } })).toEqual({
            role: "system",
            content: expect.stringContaining('{"type":"object"}')
        });
    });

    it("names models with ~ for /, and reads them back", () => {
        expect(geminiModelName("openrouter/qwen/qwen3-coder")).toBe("openrouter~qwen~qwen3-coder");
        expect(modelIdOf("models/openrouter~qwen~qwen3-coder")).toBe("openrouter/qwen/qwen3-coder");
        expect(modelIdOf("openrouter%2Fqwen")).toBe("openrouter/qwen");
        expect(splitAction("openrouter~m:streamGenerateContent")).toEqual({ model: "openrouter/m", action: "streamGenerateContent" });
        expect(splitAction("gemini-9")).toEqual({ model: "gemini-9", action: null });
        const options = [{ provider: "google-ai", models: [{ model: "gemini-9" }] }] as never;
        expect(routedModelId("gemini-9", options)).toBe("google-ai/gemini-9");
        expect(routedModelId("gemini-1", options)).toBe("gemini-1");
    });

    it("folds chunks into one response and closes a JSON array even when empty", async () => {
        const folded = aggregateGemini([
            { candidates: [{ content: { role: "model", parts: [{ text: "Hel" }] }, index: 0 }], modelVersion: "m", responseId: "r" },
            { candidates: [{ content: { role: "model", parts: [{ text: "lo" }] }, index: 0 }] },
            { candidates: [{ content: { role: "model", parts: [{ text: "" }] }, finishReason: "MAX_TOKENS", index: 0 }], usageMetadata: { totalTokenCount: 3 } }
        ]);
        expect(folded).toMatchObject({
            candidates: [{ content: { parts: [{ text: "Hello" }] }, finishReason: "MAX_TOKENS" }],
            usageMetadata: { totalTokenCount: 3 }
        });
        async function* none() {}
        const parts: string[] = [];
        for await (const piece of geminiJsonArray(none())) parts.push(piece);
        expect(JSON.parse(parts.join(""))).toEqual([]);
        expect(geminiErrorBody({ type: "rate_limit_error", message: "slow" })).toEqual({
            error: { code: 429, message: "slow", status: "RESOURCE_EXHAUSTED" }
        });
    });
});

describe("the Ollama request", () => {
    it("pairs a tool result named by its tool with the call, and reads object arguments", () => {
        const messages = ollamaToModelMessages([
            { role: "user", content: "Weather?" },
            { role: "assistant", content: "", tool_calls: [{ function: { name: "weather", arguments: { city: "Oslo" } } }] },
            { role: "tool", content: "12C", tool_name: "weather" }
        ]);
        const call = (messages[1]!.content as { toolCallId: string; input: unknown }[])[0]!;
        const result = (messages[2]!.content as { toolCallId: string; output: unknown }[])[0]!;
        expect(call.input).toEqual({ city: "Oslo" });
        expect(result.toolCallId).toBe(call.toolCallId);
        expect(result.output).toEqual({ type: "text", value: "12C" });
    });

    it("reads its images' kind from their bytes, its options, its think and its :latest", () => {
        expect(imageParts(["/9j/abc", "iVBORw"]).map((part) => (part as { mediaType: string }).mediaType)).toEqual(["image/jpeg", "image/png"]);
        expect(ollamaOptions({ num_predict: -1, stop: "x", temperature: 0.1 })).toMatchObject({
            maxOutputTokens: undefined,
            stopSequences: ["x"],
            temperature: 0.1
        });
        expect(ollamaOptions({ num_predict: 64 }).maxOutputTokens).toBe(64);
        expect(ollamaReasoning(false)).toBe("none");
        expect(ollamaReasoning("high")).toBe("high");
        expect(ollamaReasoning(true)).toBeUndefined();
        expect(ollamaModelId("llama:latest")).toBe("llama");
        expect(ollamaModelId("qwen3:8b")).toBe("qwen3:8b");
    });

    it("frames one JSON object a line, and folds lines into one answer", () => {
        expect(ndjsonLine({ a: 1 })).toBe('{"a":1}\n');
        const folded = aggregateOllama(
            [
                { model: "m", message: { role: "assistant", content: "Hi " }, done: false },
                { model: "m", message: { role: "assistant", content: "there", thinking: "hmm" }, done: false },
                { model: "m", message: { role: "assistant", content: "" }, done: true, done_reason: "stop", eval_count: 2 }
            ],
            "chat"
        );
        expect(folded).toMatchObject({ message: { content: "Hi there", thinking: "hmm" }, done: true, eval_count: 2 });
        expect(aggregateOllama([{ error: "nope" }], "chat")).toEqual({ error: "nope" });
    });

    it("knows this machine's own addresses", () => {
        for (const address of ["127.0.0.1", "127.8.9.1", "::1", "[::1]", "::ffff:127.0.0.1"]) expect(isLoopbackAddress(address)).toBe(true);
        for (const address of ["10.0.0.1", "203.0.113.1", "::2", undefined, "127.0.0.1.evil"]) expect(isLoopbackAddress(address)).toBe(false);
    });
});

describe("legacy completions", () => {
    it("ask the model to continue, or to fill the middle before a suffix", () => {
        expect(completionMessages("abc", null)[1]).toEqual({ role: "user", content: "abc" });
        expect(completionMessages("abc", "xyz")[0]!.content).toContain("xyz");
        expect(
            aggregateCompletionText(
                [{ id: "c", created: 1, model: "m", choices: [{ text: "a", finish_reason: null }] }, { id: "c", choices: [{ text: "b", finish_reason: "length" }] }, "[DONE]"],
                { total_tokens: 1 }
            )
        ).toMatchObject({ object: "text_completion", choices: [{ text: "ab", finish_reason: "length" }] });
    });
});

describe("transcription formats", () => {
    const result = {
        text: " Hello there ",
        segments: [
            { text: "Hello", startSecond: 0, endSecond: 1.25 },
            { text: "there", startSecond: 1.25, endSecond: 3661.5 }
        ],
        language: "en",
        durationInSeconds: 3661.5
    };

    it("writes SubRip and WebVTT cue times", () => {
        expect(cueTime(3661.5, ",")).toBe("01:01:01,500");
        expect(transcriptionBody("srt", result).body).toBe("1\n00:00:00,000 --> 00:00:01,250\nHello\n\n2\n00:00:01,250 --> 01:01:01,500\nthere\n");
        expect(transcriptionBody("vtt", result).body.startsWith("WEBVTT\n\n00:00:00.000 --> 00:00:01.250\nHello")).toBe(true);
    });

    it("answers json, text and verbose_json", () => {
        expect(JSON.parse(transcriptionBody("json", result).body)).toEqual({ text: "Hello there" });
        expect(transcriptionBody("text", result)).toEqual({ body: "Hello there", type: "text/plain; charset=utf-8" });
        const verbose = JSON.parse(transcriptionBody("verbose_json", result).body);
        expect(verbose).toMatchObject({ task: "transcribe", language: "en", duration: 3661.5, text: "Hello there" });
        expect(verbose.segments[0]).toEqual({ id: 0, start: 0, end: 1.25, text: "Hello" });
    });
});

describe("embedding inputs", () => {
    it("take text, never token arrays, within the size limits", () => {
        expect(embeddingInputs("one")).toEqual(["one"]);
        expect(embeddingInputs(["a", "b"])).toEqual(["a", "b"]);
        expect(isCompatError(embeddingInputs([1, 2, 3]))).toBe(true);
        expect(embeddingInputs(["x".repeat(32_001)])).toMatchObject({ type: "request_too_large" });
        expect(embeddingInputs(Array.from({ length: 100 }, () => "x".repeat(30_000)))).toMatchObject({ type: "request_too_large" });
    });

    it("answer OpenAI's list, base64 as little-endian float32", () => {
        const body = embeddingBody("m", { embeddings: [[1, 0.5]], tokens: 3 }, true);
        const bytes = Buffer.from(body.data[0]!.embedding as string, "base64");
        expect([bytes.readFloatLE(0), bytes.readFloatLE(4)]).toEqual([1, 0.5]);
        expect(body.usage).toEqual({ prompt_tokens: 3, total_tokens: 3 });
    });
});
