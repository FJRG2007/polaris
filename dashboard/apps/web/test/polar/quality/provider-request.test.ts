/**
 * Requests shaped per provider family, the one retry each refusal that names
 * a field earns, and error envelopes in a 200 turned into the failures they
 * are, so the router walks past them.
 */

import { describe, expect, it, vi } from "vitest";
import {
    familiesOf,
    inBandStatus,
    isOpenAIReasoningModel,
    providerRequestFetch,
    retryBody,
    retryKind,
    sanitizeChatBody
} from "@/lib/polar/quality/provider-request";

const tools = [{ type: "function", function: { name: "f", parameters: {} } }];

describe("families", () => {
    it("knows each family by its slug or its address", () => {
        expect(familiesOf("nvidia", "https://integrate.api.nvidia.com/v1/chat/completions").has("parallel-off")).toBe(true);
        expect(familiesOf("gateway", "https://integrate.api.nvidia.com/v1/chat/completions").has("parallel-off")).toBe(true);
        expect(familiesOf("amd", "https://x.example/v1").has("parallel-off")).toBe(true);
        expect(familiesOf("radeon-cloud", "https://x.example/v1").has("parallel-off")).toBe(true);
        expect(familiesOf("groq", "https://api.groq.com/openai/v1").has("strict-messages")).toBe(true);
        expect(familiesOf("cerebras", "https://api.cerebras.ai/v1").has("strict-messages")).toBe(true);
        expect([...familiesOf("mistral", "https://api.mistral.ai/v1")].sort()).toEqual(["mistral", "strict-messages"]);
        expect(familiesOf("openrouter", "https://openrouter.ai/api/v1").size).toBe(0);
        // "amd" inside a word is not AMD.
        expect(familiesOf("lambda", "https://api.lambdalabs.com/v1").size).toBe(0);
    });

    it("knows OpenAI's reasoning families", () => {
        for (const id of ["gpt-5", "gpt-5-mini", "openai/gpt-5.1", "o1", "o3-mini", "o4-mini-high"]) {
            expect(isOpenAIReasoningModel(id)).toBe(true);
        }
        for (const id of ["gpt-4o", "o10-model", "gpt-50", "llama-o3"]) expect(isOpenAIReasoningModel(id)).toBe(false);
    });
});

describe("sanitizing", () => {
    it("turns parallel tool calls off for NVIDIA and AMD, only when tools are sent", () => {
        const families = familiesOf("nvidia", "https://integrate.api.nvidia.com/v1");
        expect(sanitizeChatBody({ model: "m", tools }, families).parallel_tool_calls).toBe(false);
        const noTools = { model: "m" };
        expect(sanitizeChatBody(noTools, families)).toBe(noTools);
    });

    it("keeps only the message keys strict APIs read", () => {
        const body = {
            model: "llama",
            messages: [
                { role: "user", content: "hi" },
                {
                    role: "assistant",
                    content: "",
                    reasoning_content: "thinking",
                    reasoning: "x",
                    refusal: null,
                    tool_calls: [{ id: "1", type: "function", function: { name: "f", arguments: "{}" }, extra: 1 }]
                },
                { role: "tool", tool_call_id: "1", content: "ok", name: "f" }
            ]
        };
        const out = sanitizeChatBody(body, familiesOf("groq", ""));
        expect(out.messages).toEqual([
            { role: "user", content: "hi" },
            { role: "assistant", content: "", tool_calls: [{ id: "1", type: "function", function: { name: "f", arguments: "{}" } }] },
            // Groq refuses a name on a message.
            { role: "tool", tool_call_id: "1", content: "ok" }
        ]);
        // Mistral also reads `prefix`.
        const prefixed = { messages: [{ role: "assistant", content: "a", prefix: true, reasoning_content: "r" }] };
        expect(sanitizeChatBody(prefixed, familiesOf("mistral", "")).messages).toEqual([
            { role: "assistant", content: "a", prefix: true }
        ]);
        // Other families keep their messages as they are.
        expect(sanitizeChatBody(body, familiesOf("openrouter", ""))).toBe(body);
    });

    it("sends max_completion_tokens to OpenAI's reasoning families", () => {
        expect(sanitizeChatBody({ model: "gpt-5-mini", max_tokens: 100 }, new Set())).toEqual({
            model: "gpt-5-mini",
            max_completion_tokens: 100
        });
        expect(sanitizeChatBody({ model: "gpt-4o", max_tokens: 100 }, new Set())).toEqual({ model: "gpt-4o", max_tokens: 100 });
    });
});

describe("retry rules", () => {
    it("names the change a 400 asks for, once each", () => {
        const body = { max_tokens: 5 };
        expect(retryKind(400, "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead.", body, new Set())).toBe(
            "use-max-completion-tokens"
        );
        expect(retryKind(400, "max_tokens unsupported", body, new Set(["use-max-completion-tokens"]))).toBeNull();
        expect(retryKind(400, "Unrecognized request argument: max_completion_tokens", { max_completion_tokens: 5 }, new Set())).toBe(
            "use-max-tokens"
        );
        const pinned = { tool_choice: { type: "function", function: { name: "f" } } };
        expect(retryKind(400, "tool_choice must be one of none, auto, required", pinned, new Set())).toBe("tool-choice-required");
        expect(retryKind(400, "tool_choice bad", { tool_choice: "auto" }, new Set())).toBeNull();
        expect(retryKind(500, "max_tokens unsupported", body, new Set())).toBeNull();
        expect(retryKind(400, "context length exceeded", body, new Set())).toBeNull();
    });

    it("rewrites the body for each change", () => {
        expect(retryBody({ max_tokens: 5 }, "use-max-completion-tokens")).toEqual({ max_completion_tokens: 5 });
        expect(retryBody({ max_completion_tokens: 5 }, "use-max-tokens")).toEqual({ max_tokens: 5 });
        expect(retryBody({ tool_choice: { type: "function" } }, "tool-choice-required")).toEqual({ tool_choice: "required" });
    });
});

describe("in-band errors", () => {
    it("maps an envelope to the status it stands for", () => {
        expect(inBandStatus({ error: { message: "The model is overloaded" } })).toBe(503);
        expect(inBandStatus({ error: { message: "Rate limit reached", code: 429 } })).toBe(429);
        expect(inBandStatus({ error: "quota exceeded" })).toBe(429);
        expect(inBandStatus({ error: { message: "Something broke" } })).toBe(502);
        expect(inBandStatus({ choices: [{ message: {} }], error: null })).toBeNull();
        expect(inBandStatus({ choices: [{}], error: { message: "x" } })).toBeNull();
        expect(inBandStatus({ id: "x" })).toBeNull();
    });
});

const URL_ = "https://api.groq.com/openai/v1/chat/completions";
const post = (body: unknown) => ({ method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

function sse(...events: string[]): Response {
    const encoder = new TextEncoder();
    return new Response(
        new ReadableStream({
            start(controller) {
                for (const event of events) controller.enqueue(encoder.encode(event));
                controller.close();
            }
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } }
    );
}

describe("the fetch", () => {
    it("sends the shaped body", async () => {
        const base = vi.fn(async () => Response.json({ choices: [{ message: { content: "hi" } }] }));
        const shaped = providerRequestFetch("groq", base as unknown as typeof fetch);
        await shaped(URL_, post({ model: "gpt-5", max_tokens: 9, messages: [{ role: "user", content: "x", reasoning: "r" }] }));
        const sent = JSON.parse((base.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
        expect(sent).toEqual({ model: "gpt-5", max_completion_tokens: 9, messages: [{ role: "user", content: "x" }] });
    });

    it("asks once more on the 400 that names a field, and no more", async () => {
        const base = vi
            .fn()
            .mockResolvedValueOnce(new Response("Unsupported parameter: max_completion_tokens", { status: 400 }))
            .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "ok" } }] }));
        const shaped = providerRequestFetch("gateway", base as unknown as typeof fetch);
        const response = await shaped(URL_, post({ model: "o3-mini", max_tokens: 9 }));
        expect(response.status).toBe(200);
        expect(base).toHaveBeenCalledTimes(2);
        expect(JSON.parse((base.mock.calls[1] as [string, RequestInit])[1].body as string)).toEqual({ model: "o3-mini", max_tokens: 9 });

        const refusing = vi.fn(async () => new Response("tool_choice not supported", { status: 400 }));
        const again = providerRequestFetch("x", refusing as unknown as typeof fetch);
        const final = await again(URL_, post({ model: "m", tool_choice: { type: "function", function: { name: "f" } } }));
        expect(final.status).toBe(400);
        expect(refusing).toHaveBeenCalledTimes(2);
        expect(JSON.parse((refusing.mock.calls[1] as unknown as [string, RequestInit])[1].body as string).tool_choice).toBe("required");
    });

    it("turns a JSON 200 error envelope into a failure", async () => {
        const base = vi.fn(async () => Response.json({ error: { message: "Upstream overloaded", type: "server_error" } }));
        const response = await providerRequestFetch("x", base as unknown as typeof fetch)(URL_, post({ model: "m" }));
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: { message: "Upstream overloaded", type: "server_error" } });
    });

    it("turns a streamed 200 that opens with an error into a failure", async () => {
        const base = vi.fn(async () => sse('data: {"error": {"message": "rate limit hit"}}\n\n'));
        const response = await providerRequestFetch("x", base as unknown as typeof fetch)(URL_, post({ model: "m", stream: true }));
        expect(response.status).toBe(429);
    });

    it("streams an ordinary answer whole, the bytes it read first included", async () => {
        const base = vi.fn(async () => sse('data: {"choices": [{"delta": {"content": "Hel', 'lo"}}]}\n\n', "data: [DONE]\n\n"));
        const response = await providerRequestFetch("x", base as unknown as typeof fetch)(URL_, post({ model: "m", stream: true }));
        expect(response.status).toBe(200);
        expect(await response.text()).toBe('data: {"choices": [{"delta": {"content": "Hello"}}]}\n\ndata: [DONE]\n\n');
    });

    it("passes anything but a chat completion POST untouched", async () => {
        const base = vi.fn(async () => new Response("ok"));
        const shaped = providerRequestFetch("nvidia", base as unknown as typeof fetch);
        const init = { method: "POST", body: '{"tools": [1]}' };
        await shaped("https://integrate.api.nvidia.com/v1/embeddings", init);
        expect((base.mock.calls[0] as unknown as [string, RequestInit])[1]).toBe(init);
        await shaped(URL_, { method: "GET" });
        expect(base).toHaveBeenCalledTimes(2);
    });

    it("carries the caller's abort signal", async () => {
        const controller = new AbortController();
        const base = vi.fn(async (_input: unknown, init?: RequestInit) => {
            expect(init?.signal).toBe(controller.signal);
            return Response.json({ choices: [{}] });
        });
        await providerRequestFetch("x", base as unknown as typeof fetch)(URL_, { ...post({ model: "m" }), signal: controller.signal });
        expect(base).toHaveBeenCalledOnce();
    });
});
