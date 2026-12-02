/**
 * A model llama.cpp runs answers like any server model - Chat, Code and the
 * gateway reach it through `answerFetch` - but on its own runner's
 * OpenAI-compatible route, with the model's defaults and the person's preset
 * (top-k, min-p and the repeat penalty included) riding the request, and the
 * picker names its engine. A model Ollama runs still goes to Ollama.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ENGINE = "0190f1c2-7a3b-7c4d-8e5f-0a1b2c3d4e5f";
const TAG = "hf.co/bartowski/Qwen2.5-7B-Instruct-GGUF:Q4_K_M";

const state = vi.hoisted(() => ({
    settings: [] as Record<string, unknown>[],
    runner: null as Record<string, unknown> | null,
    toRunner: [] as { port: number; path: string; body: Record<string, unknown> | null }[],
    toOllama: [] as { path: string; body: Record<string, unknown> | null }[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        polarServerModelSetting: { findMany: vi.fn(async () => state.settings) },
        polarLlamaRunner: {
            findUnique: vi.fn(async () => state.runner),
            findMany: vi.fn(async () => (state.runner ? [state.runner] : [])),
            updateMany: vi.fn(async () => ({ count: 1 }))
        }
    }
}));

const sse = 'data: {"choices":[{"delta":{"content":"Hola"}}]}\n\ndata: {"choices":[],"usage":{"completion_tokens":3}}\n\ndata: [DONE]\n\n';

vi.mock("@/lib/polar/server-models/transport", () => ({
    engineEndpoint: vi.fn(async () => ({ kind: "local", host: "172.17.0.1", port: 31_000 })),
    engineFetch: () => async (input: string, init?: RequestInit) => {
        state.toOllama.push({ path: new URL(input).pathname, body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null });
        return new Response(sse, { headers: { "content-type": "text/event-stream" } });
    },
    endpointFetch: (resolve: () => Promise<{ port: number }>) => async (input: string, init?: RequestInit) => {
        const { port } = await resolve();
        const path = new URL(input).pathname;
        if (path === "/health") return Response.json({ status: "ok" });
        state.toRunner.push({ port, path, body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null });
        return new Response(sse, { headers: { "content-type": "text/event-stream" } });
    }
}));

vi.mock("@/lib/polar/server-models/service", () => ({
    engineOn: vi.fn(async () => null),
    listEngines: vi.fn(async () => [{ id: ENGINE, ownerId: "admin", status: "running", serverId: "local", serverName: "Box" }]),
    serverHardwareOf: vi.fn(async () => null),
    serverModelEntries: vi.fn(async () => [{ engine: { id: ENGINE, ownerId: "admin", status: "running", serverId: "local", serverName: "Box" }, tags: [TAG] }])
}));

import * as runtime from "@/lib/polar/local-models/runtime";
import { resetLlamaState } from "@/lib/polar/local-models/llama";
import * as rows from "@/lib/polar/server-models/rows";

const SETTING = {
    engineId: ENGINE,
    tag: TAG,
    offered: true,
    loadOnDemand: false,
    idleMinutes: 0,
    load: {},
    inference: { temperature: 0.3, topK: 40 },
    systemPrompt: "",
    profileTag: null,
    engine: "llamacpp"
};

const ask = (body: Record<string, unknown>) =>
    runtime.answerFetch(ENGINE, TAG, async () => ({ inference: { minP: 0.05, repeatPenalty: 1.1, topK: 20 }, systemPrompt: "Be brief." }))("http://engine/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify(body)
    });

beforeEach(() => {
    runtime.resetRuntimeState();
    resetLlamaState();
    state.settings = [SETTING];
    state.runner = { id: "r1", engineId: ENGINE, tag: TAG, draftTag: null, port: 41_007, image: "img", args: [], status: "ready", code: null, onDemand: false, createdAt: new Date() };
    state.toRunner = [];
    state.toOllama = [];
});

describe("a llama.cpp model's answers", () => {
    it("go to its runner's OpenAI-compatible route, named by its Hub reference, with the samplers llama-server reads", async () => {
        const response = await ask({ model: "anything", stream: true, messages: [{ role: "user", content: "hi" }] });
        expect(await response.text()).toContain("Hola");
        // Only the idle sweep reads Ollama; no answer goes there.
        expect(state.toOllama.filter((call) => call.path.endsWith("/chat/completions"))).toEqual([]);
        expect(state.toRunner).toHaveLength(1);
        const sent = state.toRunner[0]!;
        expect(sent.port).toBe(41_007);
        expect(sent.path).toBe("/v1/chat/completions");
        expect(sent.body).toMatchObject({
            model: TAG,
            temperature: 0.3,
            top_k: 20,
            min_p: 0.05,
            repeat_penalty: 1.1,
            stream_options: { include_usage: true }
        });
        expect((sent.body!.messages as { role: string; content: string }[])[0]).toEqual({ role: "system", content: "Be brief." });
    });

    it("keep what the caller asked for over the preset and the model's defaults", async () => {
        await ask({ model: "x", top_k: 5, temperature: 1, messages: [{ role: "user", content: "hi" }] });
        expect(state.toRunner[0]!.body).toMatchObject({ top_k: 5, temperature: 1 });
    });

    it("are refused with an OpenAI-style 503 when the model is not loaded and is not loaded on demand", async () => {
        state.runner = null;
        const response = await ask({ model: "x", messages: [{ role: "user", content: "hi" }] });
        expect(response.status).toBe(503);
        expect(((await response.json()) as { error: { type: string } }).error.type).toBe("unavailable_error");
        expect(state.toRunner).toEqual([]);
    });

    it("leave the model named as llama.cpp's to the picker after answering", async () => {
        const response = await ask({ model: "x", stream: true, messages: [{ role: "user", content: "hi" }] });
        await response.text();
        const view = await runtime.pickerInfo(ENGINE, [TAG]);
        expect(view[TAG]).toMatchObject({ engine: "llamacpp" });
    });
});

describe("an Ollama model's answers", () => {
    it("still go to Ollama, under its profile, without llama.cpp's samplers", async () => {
        state.settings = [{ ...SETTING, engine: "ollama", profileTag: "polaris/qwen:abcabcabcabc" }];
        await ask({ model: "x", messages: [{ role: "user", content: "hi" }] });
        expect(state.toRunner).toEqual([]);
        const chat = state.toOllama.find((call) => call.path.endsWith("/chat/completions"))!;
        expect(chat.body).toMatchObject({ model: "polaris/qwen:abcabcabcabc" });
        expect(chat.body).not.toHaveProperty("top_k");
        expect(chat.body).not.toHaveProperty("min_p");
    });
});

describe("the picker", () => {
    it("names llama.cpp as the engine of a model it runs, and offers one not loaded on demand only while its runner is ready", async () => {
        const info = await runtime.pickerInfo(ENGINE, [TAG]);
        expect(info[TAG]!.hidden).toBeUndefined();
        const provider = rows.serverModelsProvider([{ engine: { id: ENGINE, serverName: "Box" }, tags: [TAG], info }], "Your servers");
        expect(provider!.models[0]!.providerName).toBe("llama.cpp - Box");
        runtime.resetRuntimeState();
        state.runner = { ...state.runner!, status: "starting" };
        expect((await runtime.pickerInfo(ENGINE, [TAG]))[TAG]!.hidden).toBe(true);
    });
});
