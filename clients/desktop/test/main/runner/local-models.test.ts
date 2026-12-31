import { describe, expect, it } from "vitest";
import type { RunnerFrame } from "@/main/runner/connection";
import * as local from "@/main/runner/local-models";
import * as protocol from "../../../../../dashboard/packages/core/src/runner-protocol";

const TURN_ID = "7d4f7a52-8a9c-4f0e-9b7d-2c5e6f1a3b4c";

function turn(host: string, server: "ollama" | "lmstudio" | "vllm" | "llamacpp" = "lmstudio") {
    return {
        v: 1,
        type: "chat.turn" as const,
        turnId: TURN_ID,
        model: null,
        system: "You are Polar.",
        messages: [{ role: "user" as const, text: "hi" }],
        effort: null,
        mcp: null,
        local: { server, host, model: "llama3.2:3b" }
    };
}

function streamOf(lines: string[]): Response {
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            for (const line of lines) controller.enqueue(new TextEncoder().encode(line));
            controller.close();
        }
    });
    return new Response(body, { status: 200 });
}

async function settle(sent: RunnerFrame[], kinds: string[]): Promise<void> {
    for (let i = 0; i < 50 && !sent.some((frame) => frame.type === "chat.event" && kinds.includes(frame.event.kind)); i++) await new Promise((resolve) => setTimeout(resolve, 5));
}

describe("LAN addresses", () => {
    it("keeps private IP literals only", () => {
        expect(local.isPrivateLanHost("192.168.1.20")).toBe(true);
        expect(local.isPrivateLanHost("10.0.0.5")).toBe(true);
        expect(local.isPrivateLanHost("172.16.4.4")).toBe(true);
        expect(local.isPrivateLanHost("fd12:3456::1")).toBe(true);
        expect(local.isPrivateLanHost("172.32.0.1")).toBe(false);
        expect(local.isPrivateLanHost("8.8.8.8")).toBe(false);
        expect(local.isPrivateLanHost("127.0.0.1")).toBe(false);
        expect(local.isPrivateLanHost("nas.local")).toBe(false);
        expect(local.cleanLanHosts([" 192.168.1.20 ", "192.168.1.20", "203.0.113.9"])).toEqual(["192.168.1.20"]);
    });

    it("lets a turn dial loopback or an address the person added, nothing else", () => {
        expect(local.hostAllowed("loopback", [])).toBe(true);
        expect(local.hostAllowed("192.168.1.20", [])).toBe(false);
        expect(local.hostAllowed("192.168.1.20", ["192.168.1.20"])).toBe(true);
        expect(local.hostAllowed("203.0.113.9", ["203.0.113.9"])).toBe(false);
    });

    it("dials the standard port of each server", () => {
        expect(local.serverUrl("ollama", "loopback")).toBe("http://127.0.0.1:11434");
        expect(local.serverUrl("lmstudio", "loopback")).toBe("http://127.0.0.1:1234");
        expect(local.serverUrl("vllm", "10.0.0.5")).toBe("http://10.0.0.5:8000");
        expect(local.serverUrl("llamacpp", "fd12::1")).toBe("http://[fd12::1]:8080");
    });
});

describe("detectLocalServers", () => {
    it("reads Ollama's tags and an OpenAI-style listing, and skips what does not answer", async () => {
        const asked: string[] = [];
        const fetcher = (async (url: string) => {
            asked.push(url);
            if (url === "http://127.0.0.1:11434/api/tags") return Response.json({ models: [{ name: "llama3.2:3b", model: "llama3.2:3b" }] });
            if (url === "http://127.0.0.1:1234/v1/models") return Response.json({ data: [{ id: "qwen2.5-7b-instruct" }] });
            if (url === "http://127.0.0.1:8000/v1/models") return new Response("nope", { status: 404 });
            throw new Error("refused");
        }) as unknown as typeof fetch;
        const found = await local.detectLocalServers([], fetcher);
        expect(found).toEqual([
            { server: "ollama", host: "loopback", models: [{ id: "llama3.2:3b" }] },
            { server: "lmstudio", host: "loopback", models: [{ id: "qwen2.5-7b-instruct" }] }
        ]);
        expect(asked.every((url) => url.startsWith("http://127.0.0.1:"))).toBe(true);
    });

    it("never probes a public address even when one is listed", async () => {
        const asked: string[] = [];
        const fetcher = (async (url: string) => {
            asked.push(url);
            throw new Error("refused");
        }) as unknown as typeof fetch;
        await local.detectLocalServers(["8.8.8.8", "192.168.1.20"], fetcher);
        expect(asked.some((url) => url.includes("8.8.8.8"))).toBe(false);
        expect(asked.some((url) => url.includes("192.168.1.20:11434"))).toBe(true);
    });

    it("looks only for the kinds every server reads unless the server names more", async () => {
        const asked: string[] = [];
        const fetcher = (async (url: string) => {
            asked.push(url);
            throw new Error("refused");
        }) as unknown as typeof fetch;
        await local.detectLocalServers([], fetcher);
        expect(asked.sort()).toEqual(["11434/api/tags", "1234/v1/models", "8000/v1/models", "8080/v1/models"].map((tail) => `http://127.0.0.1:${tail}`).sort());
        asked.length = 0;
        await local.detectLocalServers([], fetcher, local.readableServers([...protocol.LOCAL_MODEL_SERVERS]));
        // Each port once, the shared 8080 and 5000 too.
        expect(asked.sort()).toEqual(
            ["11434/api/tags", "1234/v1/models", "8000/v1/models", "8080/v1/models", "1337/v1/models", "4891/v1/models", "5001/v1/models", "5000/v1/models", "2242/v1/models", "30000/v1/models"]
                .map((tail) => `http://127.0.0.1:${tail}`)
                .sort()
        );
    });

    it("finds Jan, GPT4All, KoboldCpp, Aphrodite and SGLang on their own ports", async () => {
        const ports: Record<string, string> = { "1337": "jan", "4891": "gpt4all", "5001": "koboldcpp", "2242": "aphrodite", "30000": "sglang" };
        const fetcher = (async (url: string) => {
            const port = /:(\d+)\/v1\/models$/.exec(url)?.[1];
            if (port && ports[port]) return Response.json({ data: [{ id: `${ports[port]}-model` }] });
            throw new Error("refused");
        }) as unknown as typeof fetch;
        const found = await local.detectLocalServers([], fetcher, protocol.LOCAL_MODEL_SERVERS);
        expect(found.map((entry) => entry.server).sort()).toEqual(["aphrodite", "gpt4all", "jan", "koboldcpp", "sglang"]);
        expect(found.find((entry) => entry.server === "jan")?.models).toEqual([{ id: "jan-model" }]);
    });

    it("tells llama.cpp from LocalAI, and text-generation-webui from TabbyAPI, by what their listing says", async () => {
        const answering = (on8080: unknown, on5000: unknown) =>
            (async (url: string) => {
                if (url === "http://127.0.0.1:8080/v1/models") return Response.json(on8080);
                if (url === "http://127.0.0.1:5000/v1/models") return Response.json(on5000);
                throw new Error("refused");
            }) as unknown as typeof fetch;
        const kinds = async (fetcher: typeof fetch) => (await local.detectLocalServers([], fetcher, protocol.LOCAL_MODEL_SERVERS)).map((entry) => entry.server).sort();
        expect(await kinds(answering({ data: [{ id: "m", owned_by: "llamacpp" }] }, { data: [{ id: "m", owned_by: "user" }] }))).toEqual(["llamacpp", "textgen"]);
        expect(await kinds(answering({ object: "list", data: [{ id: "m", object: "model" }] }, { data: [{ id: "m", owned_by: "tabbyAPI" }] }))).toEqual(["localai", "tabbyapi"]);
        // Nothing to tell them by: the one listed first, which is what 8080 always was.
        expect(await kinds(answering({ data: [] }, { data: [] }))).toEqual(["llamacpp", "textgen"]);
        // A server that reads only the base kinds hears of nothing on 5000, and llama.cpp on 8080 whatever answers there.
        const base = await local.detectLocalServers([], answering({ data: [{ id: "m", object: "model" }] }, { data: [{ id: "m", owned_by: "user" }] }));
        expect(base.map((entry) => entry.server)).toEqual(["llamacpp"]);
    });

    it("reads the kinds a server named, keeping only those this runner knows", () => {
        expect(local.readableServers(undefined)).toEqual(["ollama", "lmstudio", "vllm", "llamacpp"]);
        expect(local.readableServers(["ollama", "jan", "someday"])).toEqual(["ollama", "jan"]);
    });
});

describe("readStreamLine", () => {
    it("reads content, reasoning, finish and usage", () => {
        expect(local.readStreamLine('data: {"choices":[{"delta":{"content":"Hi"}}]}')).toEqual({ text: "Hi" });
        expect(local.readStreamLine('data: {"choices":[{"delta":{"reasoning_content":"hmm"}}]}')).toEqual({ reasoning: "hmm" });
        expect(local.readStreamLine('data: {"choices":[{"delta":{},"finish_reason":"length"}]}')).toEqual({ finish: "length" });
        expect(local.readStreamLine('data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2}}')).toEqual({ usage: { input: 5, output: 2 } });
        expect(local.readStreamLine("data: [DONE]")).toBe("done");
        expect(local.readStreamLine(": keep-alive")).toBeNull();
    });
});

describe("LocalChat", () => {
    it("streams a turn as chat events in order", async () => {
        const sent: RunnerFrame[] = [];
        let body = "";
        const host = new local.LocalChat({
            send: (frame) => (sent.push(frame), true),
            lanHosts: () => [],
            fetch: (async (url: string, init: RequestInit) => {
                expect(url).toBe("http://127.0.0.1:1234/v1/chat/completions");
                body = String(init.body);
                return streamOf(['data: {"choices":[{"delta":{"content":"Hel"}}]}\n', 'data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}]}\n', "data: [DONE]\n"]);
            }) as unknown as typeof fetch
        });
        expect(host.handle(turn("loopback"))).toBe(true);
        await settle(sent, ["finish"]);
        expect(JSON.parse(body).messages).toEqual([{ role: "system", content: "You are Polar." }, { role: "user", content: "hi" }]);
        const events = sent.map((frame) => (frame.type === "chat.event" ? [frame.seq, frame.event] : null));
        expect(events).toEqual([[0, { kind: "text", text: "Hel" }], [1, { kind: "text", text: "lo" }], [2, { kind: "finish", reason: "stop" }]]);
    });

    it("refuses a host the person never added, without dialing it", async () => {
        const sent: RunnerFrame[] = [];
        let dialed = false;
        const host = new local.LocalChat({
            send: (frame) => (sent.push(frame), true),
            lanHosts: () => [],
            fetch: (async () => ((dialed = true), new Response(""))) as unknown as typeof fetch
        });
        host.handle(turn("192.168.1.20"));
        await settle(sent, ["error"]);
        expect(dialed).toBe(false);
        expect(sent[0]).toMatchObject({ type: "chat.event", event: { kind: "error", code: "not-installed" } });
    });

    it("leaves a Claude turn to the Claude chat", () => {
        const host = new local.LocalChat({ send: () => true, lanHosts: () => [] });
        const { local: _local, ...claude } = turn("loopback");
        expect(host.handle(claude)).toBe(false);
    });
});

describe("local tool calls", () => {
    it("adds up a streamed call and reads its arguments", () => {
        const first = local.readStreamLine('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"list_tasks","arguments":"{\\"li"}}]}}]}');
        const second = local.readStreamLine('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"mit\\":5}"}}]},"finish_reason":"tool_calls"}]}');
        expect(first).toMatchObject({ calls: [{ index: 0, id: "c1", name: "list_tasks" }] });
        expect(second).toMatchObject({ finish: "tool-calls" });
        const deltas = [...(first as { calls: local.ToolCallDelta[] }).calls, ...(second as { calls: local.ToolCallDelta[] }).calls];
        expect(local.collectToolCalls(deltas, TURN_ID)).toEqual([{ kind: "tool-call", callId: "c1", name: "list_tasks", input: { limit: 5 } }]);
    });

    it("gives a call with broken arguments an empty input and an id when it had none", () => {
        expect(local.collectToolCalls([{ index: 2, name: "x", arguments: "{oops" }], TURN_ID)).toEqual([
            { kind: "tool-call", callId: `${TURN_ID}-2`, name: "x", input: {} }
        ]);
    });

    it("sends the conversation with its calls and results in the OpenAI shape", () => {
        const base = turn("loopback");
        const messages = local.chatMessages({
            ...base,
            local: {
                ...base.local,
                conversation: [
                    { role: "user", text: "tasks?" },
                    { role: "assistant", text: "", calls: [{ callId: "c1", name: "list_tasks", input: "{}" }] },
                    { role: "tool", callId: "c1", text: "[]" }
                ]
            }
        });
        expect(messages).toEqual([
            { role: "system", content: "You are Polar." },
            { role: "user", content: "tasks?" },
            { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "list_tasks", arguments: "{}" } }] },
            { role: "tool", tool_call_id: "c1", content: "[]" }
        ]);
    });

    it("names why a server refused", () => {
        expect(local.readRefusal(400, '{"error":"llama3 does not support tools"}')).toBe("tools");
        expect(local.readRefusal(404, '{"error":"model \\"x\\" not found, try pulling it first"}')).toBe("model-missing");
        expect(local.readRefusal(400, '{"error":{"message":"No models loaded. Please load a model"}}')).toBe("model-missing");
        expect(local.readRefusal(429, "")).toBe("rate-limited");
        expect(local.readRefusal(500, "boom")).toBe("failed");
    });

    it("asks again without tools when the model does not take them, and ends with the calls it asked for", async () => {
        const sent: RunnerFrame[] = [];
        const bodies: Record<string, unknown>[] = [];
        const host = new local.LocalChat({
            send: (frame) => (sent.push(frame), true),
            lanHosts: () => [],
            fetch: (async (_url: string, init: RequestInit) => {
                bodies.push(JSON.parse(String(init.body)));
                if (bodies.length === 1) return new Response('{"error":"does not support tools"}', { status: 400 });
                return streamOf(['data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n']);
            }) as unknown as typeof fetch
        });
        const base = turn("loopback");
        host.handle({ ...base, local: { ...base.local, tools: [{ name: "list_tasks", parameters: { type: "object" } }] } });
        await settle(sent, ["finish"]);
        expect(bodies[0]!.tools).toEqual([{ type: "function", function: { name: "list_tasks", parameters: { type: "object" } } }]);
        expect(bodies[1]!.tools).toBeUndefined();
        expect(sent.map((frame) => (frame.type === "chat.event" ? frame.event.kind : null))).toEqual(["text", "finish"]);
    });

    it("emits the calls a turn asked for and finishes on tool-calls", async () => {
        const sent: RunnerFrame[] = [];
        const host = new local.LocalChat({
            send: (frame) => (sent.push(frame), true),
            lanHosts: () => [],
            fetch: (async () =>
                streamOf([
                    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"list_tasks","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n'
                ])) as unknown as typeof fetch
        });
        const base = turn("loopback");
        host.handle({ ...base, local: { ...base.local, tools: [{ name: "list_tasks", parameters: {} }] } });
        await settle(sent, ["finish"]);
        expect(sent.map((frame) => (frame.type === "chat.event" ? frame.event : null))).toEqual([
            { kind: "tool-call", callId: "c1", name: "list_tasks", input: {} },
            { kind: "finish", reason: "tool-calls" }
        ]);
    });

    it("sends an Ollama model set to llama.cpp to it, with its key and the tools", async () => {
        const sent: RunnerFrame[] = [];
        const asked: { url: string; auth: string | undefined; tools: unknown }[] = [];
        const host = new local.LocalChat({
            send: (frame) => (sent.push(frame), true),
            lanHosts: () => [],
            engines: {
                route: async () => ({ url: "http://127.0.0.1:5555", key: "fixture-key" }),
                settingsFor: async () => ({ engine: "llamacpp" as const })
            },
            fetch: (async (url: string, init: RequestInit) => {
                asked.push({ url, auth: (init.headers as Record<string, string>).Authorization, tools: JSON.parse(String(init.body)).tools });
                return streamOf(['data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"list_tasks","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n']);
            }) as unknown as typeof fetch
        });
        const base = turn("loopback", "ollama");
        host.handle({ ...base, local: { ...base.local, tools: [{ name: "list_tasks", parameters: {} }] } });
        await settle(sent, ["finish"]);
        expect(asked).toEqual([{ url: "http://127.0.0.1:5555/v1/chat/completions", auth: "Bearer fixture-key", tools: [{ type: "function", function: { name: "list_tasks", parameters: {} } }] }]);
        expect(sent.map((frame) => (frame.type === "chat.event" ? frame.event.kind : null))).toEqual(["tool-call", "finish"]);
    });

    it("says the server is unreachable when nothing answers at its port", async () => {
        const sent: RunnerFrame[] = [];
        const host = new local.LocalChat({
            send: (frame) => (sent.push(frame), true),
            lanHosts: () => [],
            fetch: (async () => {
                throw new TypeError("fetch failed");
            }) as unknown as typeof fetch
        });
        host.handle(turn("loopback"));
        await settle(sent, ["error"]);
        expect(sent[0]).toMatchObject({ event: { kind: "error", code: "unreachable" } });
    });
});
describe("turn options on the wire", () => {
    const base = turn("loopback", "ollama");

    it("keeps reading a turn from a server that sends no options", () => {
        const parsed = protocol.serverChatTurnSchema.safeParse(base);
        expect(parsed.success).toBe(true);
        expect(parsed.success && parsed.data.local?.options).toBeUndefined();
    });

    it("reads the options, and drops a key it does not know instead of the turn", () => {
        const parsed = protocol.serverChatTurnSchema.safeParse({ ...base, local: { ...base.local, options: { contextLength: 8192, temperature: 0.4, later: true } } });
        expect(parsed.success).toBe(true);
        expect(parsed.success && parsed.data.local?.options).toEqual({ contextLength: 8192, temperature: 0.4 });
    });

    it("refuses a context outside the range", () => {
        expect(protocol.serverChatTurnSchema.safeParse({ ...base, local: { ...base.local, options: { contextLength: 10 } } }).success).toBe(false);
    });

    it("reads a model's size from Ollama's listing, and lists without one elsewhere", () => {
        expect(local.readModelList("ollama", { models: [{ model: "qwen3:8b", size: 5_200_000_000 }, { model: "x:1", size: -3 }] })).toEqual([
            { id: "qwen3:8b", size: 5_200_000_000 },
            { id: "x:1" }
        ]);
        expect(local.readModelList("openai", { data: [{ id: "m", size: 9 }] })).toEqual([{ id: "m" }]);
    });

    it("sends Ollama the context and samplers as options on its own chat route", () => {
        const request = local.turnRequest({ ...base.local, options: { contextLength: 32768, temperature: 0.2, topK: 20, maxTokens: 500 } }, [], false);
        expect(request.path).toBe("/api/chat");
        expect(request.body.options).toEqual({ num_ctx: 32768, temperature: 0.2, top_k: 20, num_predict: 500 });
        expect(request.body).not.toHaveProperty("stream_options");
    });

    it("caps the context at what the model was trained for", () => {
        expect(local.turnRequest({ ...base.local, options: { contextLength: 32768 } }, [], false, 8192).body.options).toEqual({ num_ctx: 8192 });
        expect(local.trainedContextOf({ model_info: { "general.architecture": "llama", "llama.context_length": 131072 } })).toBe(131072);
        expect(local.trainedContextOf({ model_info: {} })).toBeNull();
    });

    it("sends each OpenAI-compatible server the samplers it documents, and never a context", () => {
        const options = { contextLength: 16384, temperature: 0.5, topK: 30, minP: 0.05, repeatPenalty: 1.1 };
        const lmstudio = local.turnRequest({ ...base.local, server: "lmstudio", options }, [], false).body;
        expect(lmstudio).toMatchObject({ temperature: 0.5, top_k: 30, repeat_penalty: 1.1 });
        expect(lmstudio).not.toHaveProperty("min_p");
        const vllm = local.turnRequest({ ...base.local, server: "vllm", options }, [], false).body;
        expect(vllm).toMatchObject({ top_k: 30, min_p: 0.05, repetition_penalty: 1.1 });
        const llamacpp = local.turnRequest({ ...base.local, server: "llamacpp", options }, [], false).body;
        expect(llamacpp).toMatchObject({ top_k: 30, min_p: 0.05, repeat_penalty: 1.1 });
        for (const body of [lmstudio, vllm, llamacpp]) {
            expect(JSON.stringify(body)).not.toContain("16384");
            expect(body.stream_options).toEqual({ include_usage: true });
        }
    });

    it("streams an Ollama turn from its own route, asking the model's trained context once", async () => {
        const sent: RunnerFrame[] = [];
        const asked: { url: string; body: Record<string, unknown>; }[] = [];
        const host = new local.LocalChat({
            send: (frame) => (sent.push(frame), true),
            lanHosts: () => [],
            fetch: (async (url: string, init: RequestInit) => {
                asked.push({ url, body: JSON.parse(String(init.body)) });
                if (url.endsWith("/api/show")) return Response.json({ model_info: { "qwen3.context_length": 40960 } });
                return streamOf([
                    '{"message":{"role":"assistant","content":"","thinking":"hm"},"done":false}\n{"message":{"role":"assistant","content":"Hi"},"done":false}\n',
                    '{"message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"list_tasks","arguments":{"limit":3}}}]},"done":false}\n',
                    '{"message":{"role":"assistant","content":""},"done":true,"done_reason":"stop","prompt_eval_count":12,"eval_count":4}'
                ]);
            }) as unknown as typeof fetch
        });
        const options = { contextLength: 32768 };
        const tools = [{ name: "list_tasks", parameters: { type: "object" } }];
        host.handle({ ...base, local: { ...base.local, tools, options } });
        await settle(sent, ["finish"]);
        host.handle({ ...base, turnId: "8d4f7a52-8a9c-4f0e-9b7d-2c5e6f1a3b4c", local: { ...base.local, tools, options } });
        for (let i = 0; i < 50 && sent.filter((frame) => frame.type === "chat.event" && frame.event.kind === "finish").length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 5));
        expect(asked.filter((entry) => entry.url.endsWith("/api/show"))).toHaveLength(1);
        const chats = asked.filter((entry) => entry.url === "http://127.0.0.1:11434/api/chat");
        expect(chats).toHaveLength(2);
        expect(chats.every((entry) => (entry.body.options as { num_ctx: number; }).num_ctx === 32768)).toBe(true);
        const first = sent.filter((frame) => frame.type === "chat.event" && frame.turnId === TURN_ID).map((frame) => (frame.type === "chat.event" ? frame.event : null));
        expect(first).toEqual([
            { kind: "reasoning", text: "hm" },
            { kind: "text", text: "Hi" },
            { kind: "tool-call", callId: `${TURN_ID}-0`, name: "list_tasks", input: { limit: 3 } },
            { kind: "finish", reason: "tool-calls", usage: { input: 12, output: 4 } }
        ]);
    });

    it("writes an earlier call for Ollama with its arguments as an object", () => {
        const messages = local.chatMessages(
            {
                system: "",
                messages: [{ role: "user", text: "hi" }],
                local: {
                    ...base.local,
                    conversation: [
                        { role: "user", text: "tasks?" },
                        { role: "assistant", text: "", calls: [{ callId: "c1", name: "list_tasks", input: "{\"limit\":2}" }] },
                        { role: "tool", callId: "c1", text: "[]" }
                    ]
                }
            },
            { native: "ollama" }
        );
        expect(messages).toEqual([
            { role: "user", content: "tasks?" },
            { role: "assistant", content: "", tool_calls: [{ function: { name: "list_tasks", arguments: { limit: 2 } } }] },
            { role: "tool", content: "[]" }
        ]);
    });
});

describe("tools in the prompt", () => {
    const tools = [{ name: "list_tasks", parameters: { type: "object", properties: { limit: { type: "integer" } }, required: ["limit"] } }];

    function rigFallback(lines: string[]) {
        const sent: RunnerFrame[] = [];
        const bodies: Record<string, unknown>[] = [];
        const host = new local.LocalChat({
            send: (frame) => (sent.push(frame), true),
            lanHosts: () => [],
            fetch: (async (_url: string, init: RequestInit) => {
                bodies.push(JSON.parse(String(init.body)));
                if (bodies.at(-1)!.tools) return new Response('{"error":"model does not support tools"}', { status: 400 });
                return streamOf(lines);
            }) as unknown as typeof fetch
        });
        return { host, sent, bodies };
    }

    it("offers the tools in the prompt when the model refuses them, and reads the call it writes", async () => {
        const { host, sent, bodies } = rigFallback([
            'data: {"choices":[{"delta":{"content":"Let me look. <tool"}}]}\n',
            'data: {"choices":[{"delta":{"content":"_call>\\n{\\"name\\": \\"list_tasks\\", \\"arguments\\": {\\"limit\\": 5,}}\\n</tool_call>"},"finish_reason":"stop"}]}\n'
        ]);
        const base = turn("loopback");
        host.handle({ ...base, local: { ...base.local, tools } });
        await settle(sent, ["finish", "error"]);
        expect(bodies).toHaveLength(2);
        expect(bodies[1]!.tools).toBeUndefined();
        const system = (bodies[1]!.messages as { role: string; content: string; }[])[0]!;
        expect(system.role).toBe("system");
        expect(system.content).toContain("<tool_call>");
        expect(system.content).toContain("\"list_tasks\"");
        expect(sent.map((frame) => (frame.type === "chat.event" ? frame.event : null))).toEqual([
            { kind: "text", text: "Let me look. " },
            { kind: "tool-call", callId: `${TURN_ID}-fallback-0`, name: "list_tasks", input: { limit: 5 } },
            { kind: "finish", reason: "tool-calls" }
        ]);
    });

    it("goes straight to the prompt for a model that refused tools before", async () => {
        const { host, sent, bodies } = rigFallback(['data: {"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}]}\n']);
        const base = turn("loopback");
        host.handle({ ...base, local: { ...base.local, tools } });
        await settle(sent, ["finish"]);
        sent.length = 0;
        host.handle({ ...base, turnId: "8d4f7a52-8a9c-4f0e-9b7d-2c5e6f1a3b4c", local: { ...base.local, tools } });
        await settle(sent, ["finish"]);
        expect(bodies).toHaveLength(3);
        expect(bodies[2]!.tools).toBeUndefined();
    });

    it("runs no call whose arguments break the tool's schema", async () => {
        const { host, sent } = rigFallback(['data: {"choices":[{"delta":{"content":"<tool_call>{\\"name\\": \\"list_tasks\\", \\"arguments\\": {\\"limit\\": \\"all\\"}}</tool_call>"},"finish_reason":"stop"}]}\n']);
        const base = turn("loopback");
        host.handle({ ...base, local: { ...base.local, tools } });
        await settle(sent, ["finish", "error"]);
        expect(sent.map((frame) => (frame.type === "chat.event" ? frame.event : null))).toEqual([{ kind: "error", code: "failed" }]);
    });

    it("writes earlier calls and results as the text the model reads them in", () => {
        const messages = local.chatMessages(
            {
                system: "You are Polar.",
                messages: [{ role: "user", text: "hi" }],
                local: {
                    server: "lmstudio",
                    host: "loopback",
                    model: "m",
                    tools,
                    conversation: [
                        { role: "user", text: "tasks?" },
                        { role: "assistant", text: "", calls: [{ callId: "c1", name: "list_tasks", input: "{\"limit\":2}" }] },
                        { role: "tool", callId: "c1", text: "[]" }
                    ]
                }
            },
            { fallback: true }
        );
        expect(messages[2]).toEqual({ role: "assistant", content: "<tool_call>\n{\"name\":\"list_tasks\",\"arguments\":{\"limit\":2}}\n</tool_call>" });
        expect(messages[3]).toEqual({ role: "user", content: "<tool_response>\n{\"name\":\"list_tasks\",\"content\":\"[]\"}\n</tool_response>" });
    });
});
