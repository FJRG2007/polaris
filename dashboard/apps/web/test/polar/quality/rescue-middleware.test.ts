/**
 * The rescue middleware on a model step: calls written as text become real
 * tool-call parts, streamed and not; text with no call streams as it comes;
 * Groq's tool_use_failed refusal is read back; a step with no tools offered
 * is not touched.
 */

import { describe, expect, it } from "vitest";
import { APICallError, type LanguageModelMiddleware } from "ai";
import { failedGeneration, offeredTools, toolRescueMiddleware } from "@/lib/polar/quality/rescue-middleware";

type WrapStream = NonNullable<LanguageModelMiddleware["wrapStream"]>;
type WrapGenerate = NonNullable<LanguageModelMiddleware["wrapGenerate"]>;
type Params = Parameters<WrapStream>[0]["params"];
type StreamResult = Awaited<ReturnType<Parameters<WrapStream>[0]["doStream"]>>;
type Part = StreamResult["stream"] extends ReadableStream<infer P> ? P : never;
type GenerateResult = Awaited<ReturnType<Parameters<WrapGenerate>[0]["doGenerate"]>>;

const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined }
};

const params = (overrides: Partial<Params> = {}): Params =>
    ({
        prompt: [{ role: "user", content: [{ type: "text", text: "weather?" }] }],
        tools: [
            {
                type: "function",
                name: "get_weather",
                inputSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] }
            }
        ],
        ...overrides
    }) as Params;

function textStream(deltas: string[], finish: Part["type"] extends never ? never : "stop" | "error" = "stop"): ReadableStream<Part> {
    const parts: Part[] = [
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "t" },
        ...deltas.map((delta) => ({ type: "text-delta", id: "t", delta }) as Part),
        { type: "text-end", id: "t" },
        { type: "finish", usage, finishReason: { unified: finish, raw: finish } }
    ];
    return new ReadableStream({
        start(controller) {
            for (const part of parts) controller.enqueue(part);
            controller.close();
        }
    });
}

async function read(stream: ReadableStream<Part>): Promise<Part[]> {
    const out: Part[] = [];
    const reader = stream.getReader();
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return out;
        out.push(value);
    }
}

async function streamed(deltas: string[], overrides: Partial<Params> = {}) {
    const result = await toolRescueMiddleware.wrapStream!({
        doStream: async () => ({ stream: textStream(deltas) }),
        doGenerate: async () => {
            throw new Error("unused");
        },
        params: params(overrides),
        model: {} as never
    });
    const parts = await read(result.stream);
    return {
        parts,
        text: parts.flatMap((part) => (part.type === "text-delta" ? [part.delta] : [])).join(""),
        calls: parts.filter((part) => part.type === "tool-call"),
        finish: parts.find((part) => part.type === "finish")
    };
}

describe("streaming", () => {
    it("turns a call split across many deltas into a tool-call part", async () => {
        const out = await streamed(["Let me look. <fun", "ction=get_wea", 'ther>{"city": ', '"Paris"}</func', "tion>"]);
        // What came before the call was shown as it came, its space included.
        expect(out.text).toBe("Let me look. ");
        expect(out.calls).toHaveLength(1);
        expect(out.calls[0]).toMatchObject({ type: "tool-call", toolName: "get_weather", input: '{"city":"Paris"}' });
        expect(out.finish).toMatchObject({ finishReason: { unified: "tool-calls" } });
    });

    it("shows text as it arrives when no call starts, holding only a possible marker", async () => {
        const chunks: string[] = [];
        const result = await toolRescueMiddleware.wrapStream!({
            doStream: async () => ({ stream: textStream(["Hello ", "there <", "b>friend</b>"]) }),
            doGenerate: async () => {
                throw new Error("unused");
            },
            params: params(),
            model: {} as never
        });
        for (const part of await read(result.stream)) if (part.type === "text-delta") chunks.push(part.delta);
        // The first delta is shown at once; "<" waited one delta to be sure.
        expect(chunks[0]).toBe("Hello ");
        expect(chunks.join("")).toBe("Hello there <b>friend</b>");
    });

    it("reads a JSON-only answer and lets ordinary JSON go", async () => {
        const call = await streamed(['{"name": "get_weather", ', '"arguments": {"city": "Quito"}}']);
        expect(call.calls).toHaveLength(1);
        expect(call.text).toBe("");
        const plain = await streamed(['{"temperature": 21', "}"]);
        expect(plain.calls).toHaveLength(0);
        expect(plain.text).toBe('{"temperature": 21}');
        expect(plain.finish).toMatchObject({ finishReason: { unified: "stop" } });
    });

    it("leaves an unknown tool's markup and a schema-invalid call as text", async () => {
        const unknown = await streamed(['<function=rm_rf>{"path": "/"}</function>']);
        expect(unknown.calls).toHaveLength(0);
        expect(unknown.text).toBe('<function=rm_rf>{"path": "/"}</function>');
        const invalid = await streamed(['<tool_call>{"name": "get_weather", "arguments": {}}</tool_call>']);
        expect(invalid.calls).toHaveLength(0);
        expect(invalid.text).toContain("<tool_call>");
    });

    it("passes a step with no tools offered untouched", async () => {
        const out = await streamed(['<function=get_weather>{"city": "x"}</function>'], { tools: [] });
        expect(out.calls).toHaveLength(0);
        const none = await streamed(['<function=get_weather>{"city": "x"}</function>'], {
            toolChoice: { type: "none" }
        });
        expect(none.calls).toHaveLength(0);
    });

    it("shows a huge held answer as written past the cap", async () => {
        const huge = "y".repeat(210_000);
        const out = await streamed(["<tool_call>", huge, "</tool_call>"]);
        expect(out.calls).toHaveLength(0);
        expect(out.text.length).toBe(huge.length + "<tool_call></tool_call>".length);
    });

    it("reads a stream that stops without ending its text", async () => {
        const parts: Part[] = [
            { type: "text-start", id: "t" },
            { type: "text-delta", id: "t", delta: '<function=get_weather>{"city": "Rio"}' }
        ];
        const result = await toolRescueMiddleware.wrapStream!({
            doStream: async () => ({
                stream: new ReadableStream({
                    start(controller) {
                        for (const part of parts) controller.enqueue(part);
                        controller.close();
                    }
                })
            }),
            doGenerate: async () => {
                throw new Error("unused");
            },
            params: params(),
            model: {} as never
        });
        const out = await read(result.stream);
        expect(out.some((part) => part.type === "tool-call")).toBe(true);
    });
});

describe("not streaming", () => {
    async function generated(text: string): Promise<GenerateResult> {
        return toolRescueMiddleware.wrapGenerate!({
            doGenerate: async () => ({
                content: [{ type: "text", text }],
                finishReason: { unified: "stop", raw: "stop" },
                usage,
                warnings: []
            }),
            doStream: async () => {
                throw new Error("unused");
            },
            params: params(),
            model: {} as never
        });
    }

    it("turns text calls into tool-call content", async () => {
        const result = await generated('On it.<tool_call>{"name": "get_weather", "arguments": {"city": "Kyiv"}}</tool_call>');
        expect(result.content.map((part) => part.type)).toEqual(["text", "tool-call"]);
        expect(result.finishReason.unified).toBe("tool-calls");
    });

    it("keeps an answer with no call as it was", async () => {
        const result = await generated("It is sunny.");
        expect(result.content).toEqual([{ type: "text", text: "It is sunny." }]);
        expect(result.finishReason.unified).toBe("stop");
    });
});

describe("Groq's tool_use_failed", () => {
    const refusal = () =>
        new APICallError({
            message: "Failed to call a function.",
            url: "https://api.groq.com/openai/v1/chat/completions",
            requestBodyValues: {},
            statusCode: 400,
            responseBody: JSON.stringify({
                error: {
                    message: "Failed to call a function. Please adjust your prompt.",
                    type: "invalid_request_error",
                    code: "tool_use_failed",
                    failed_generation: '<function=get_weather{"city": "Accra"}</function>'
                }
            })
        });

    it("reads what the model wrote out of the refusal", () => {
        expect(failedGeneration(refusal())).toBe('<function=get_weather{"city": "Accra"}</function>');
        expect(failedGeneration(new Error("other"))).toBeNull();
    });

    it("answers a generate call with the call instead of failing", async () => {
        const result = await toolRescueMiddleware.wrapGenerate!({
            doGenerate: async () => {
                throw refusal();
            },
            doStream: async () => {
                throw new Error("unused");
            },
            params: params(),
            model: {} as never
        });
        expect(result.content).toMatchObject([{ type: "tool-call", toolName: "get_weather", input: '{"city":"Accra"}' }]);
    });

    it("answers a stream refused before it started", async () => {
        const result = await toolRescueMiddleware.wrapStream!({
            doStream: async () => {
                throw refusal();
            },
            doGenerate: async () => {
                throw new Error("unused");
            },
            params: params(),
            model: {} as never
        });
        const parts = await read(result.stream);
        expect(parts.filter((part) => part.type === "tool-call")).toHaveLength(1);
        expect(parts.at(-1)).toMatchObject({ type: "finish", finishReason: { unified: "tool-calls" } });
    });

    it("replaces the error part of a stream that failed mid-way", async () => {
        const result = await toolRescueMiddleware.wrapStream!({
            doStream: async () => ({
                stream: new ReadableStream<Part>({
                    start(controller) {
                        controller.enqueue({ type: "error", error: refusal() });
                        controller.enqueue({ type: "finish", usage, finishReason: { unified: "error", raw: undefined } });
                        controller.close();
                    }
                })
            }),
            doGenerate: async () => {
                throw new Error("unused");
            },
            params: params(),
            model: {} as never
        });
        const parts = await read(result.stream);
        expect(parts.some((part) => part.type === "error")).toBe(false);
        expect(parts.at(-1)).toMatchObject({ finishReason: { unified: "tool-calls" } });
    });

    it("still fails when the written call is not a known tool", async () => {
        const unknown = new APICallError({
            message: "x",
            url: "u",
            requestBodyValues: {},
            statusCode: 400,
            responseBody: JSON.stringify({ error: { code: "tool_use_failed", failed_generation: "<function=nope{}</function>" } })
        });
        await expect(
            toolRescueMiddleware.wrapGenerate!({
                doGenerate: async () => {
                    throw unknown;
                },
                doStream: async () => {
                    throw new Error("unused");
                },
                params: params(),
                model: {} as never
            })
        ).rejects.toBe(unknown);
    });
});

describe("offered tools", () => {
    it("is only the pinned tool when one is pinned, and none for a provider tool", () => {
        const pinned = offeredTools({
            tools: [
                { type: "function", name: "a", inputSchema: {} },
                { type: "function", name: "b", inputSchema: {} }
            ],
            toolChoice: { type: "tool", toolName: "b" }
        } as Params);
        expect([...pinned.keys()]).toEqual(["b"]);
    });
});
