/**
 * Load settings and inference presets: validated with bounds, mapped to what
 * Ollama reads per model (its profile), per request (its OpenAI-compatible
 * API) or once per server (its environment), and what it ignores said rather
 * than dropped. The profile a model's settings become is named by them.
 */

import { describe, expect, it } from "vitest";
import * as params from "@/lib/polar/local-models/params";
import { profileFor } from "@/lib/polar/local-models/profile";
import * as core from "@polaris/core";

const ENGINE = "0190f1c2-7a3b-7c4d-8e5f-0a1b2c3d4e5f";

describe("validation", () => {
    it("bounds every load setting and refuses unknown ones", () => {
        expect(params.loadParamsSchema.safeParse({ contextLength: 8192, gpuLayers: -1, threads: 8, useMmap: true }).success).toBe(true);
        expect(params.loadParamsSchema.safeParse({ contextLength: 100 }).success).toBe(false);
        expect(params.loadParamsSchema.safeParse({ contextLength: 2_000_000 }).success).toBe(false);
        expect(params.loadParamsSchema.safeParse({ gpuLayers: -2 }).success).toBe(false);
        expect(params.loadParamsSchema.safeParse({ threads: 0 }).success).toBe(false);
        expect(params.loadParamsSchema.safeParse({ contextLength: 8192.5 }).success).toBe(false);
        expect(params.loadParamsSchema.safeParse({ numa: true }).success).toBe(false);
    });

    it("bounds sampling, stop sequences and a JSON schema", () => {
        expect(params.inferenceParamsSchema.safeParse({ temperature: 0.7, topP: 0.9, topK: 40, minP: 0.05, repeatPenalty: 1.1 }).success).toBe(true);
        expect(params.inferenceParamsSchema.safeParse({ temperature: 3 }).success).toBe(false);
        expect(params.inferenceParamsSchema.safeParse({ topP: 1.5 }).success).toBe(false);
        expect(params.inferenceParamsSchema.safeParse({ stop: Array.from({ length: 9 }, () => "x") }).success).toBe(false);
        expect(params.inferenceParamsSchema.safeParse({ stop: [""] }).success).toBe(false);
        expect(params.inferenceParamsSchema.safeParse({ jsonSchema: { type: "object", properties: { a: { type: "string" } } } }).success).toBe(true);
        expect(params.inferenceParamsSchema.safeParse({ jsonSchema: { hello: "world" } }).success).toBe(false);
        expect(params.inferenceParamsSchema.safeParse({ jsonSchema: { type: "object", description: "x".repeat(params.JSON_SCHEMA_MAX_CHARS) } }).success).toBe(false);
    });

    it("validates a preset whole, with a trimmed name and defaults", () => {
        expect(params.presetSchema.parse({ name: "  Precise  " })).toEqual({ name: "Precise", inference: {}, systemPrompt: "" });
        expect(params.presetSchema.safeParse({ name: "" }).success).toBe(false);
        expect(params.presetSchema.safeParse({ name: "x".repeat(61) }).success).toBe(false);
        expect(params.presetSchema.safeParse({ name: "a", systemPrompt: "x".repeat(params.SYSTEM_PROMPT_MAX + 1) }).success).toBe(false);
        expect(params.presetSchema.safeParse({ name: "a", extra: 1 }).success).toBe(false);
    });

    it("defaults a model's settings and bounds its idle time", () => {
        expect(params.modelSettingSchema.parse({})).toEqual({ offered: true, loadOnDemand: true, idleMinutes: 0, load: {}, inference: {}, systemPrompt: "" });
        expect(params.modelSettingSchema.safeParse({ idleMinutes: 1441 }).success).toBe(false);
    });

    it("reads a stored column that no longer validates as nothing", () => {
        expect(params.readLoadParams({ contextLength: 1 })).toEqual({});
        expect(params.readInference(null)).toEqual({});
        expect(params.readInference({ temperature: 0.2 })).toEqual({ temperature: 0.2 });
    });
});

describe("what Ollama reads", () => {
    it("maps load settings and model defaults to its parameter names", () => {
        expect(
            params.ollamaParameters(
                { contextLength: 16_384, gpuLayers: 20, threads: 8, batchSize: 512, useMmap: false, seed: 7, useMlock: true, ropeFreqBase: 10_000, draftModel: "x" },
                { temperature: 0.3, topP: 0.9, topK: 40, minP: 0.05, repeatPenalty: 1.1, presencePenalty: 0.5, maxTokens: 512, stop: ["</s>"] }
            )
        ).toEqual({
            num_ctx: 16_384,
            num_gpu: 20,
            num_thread: 8,
            num_batch: 512,
            use_mmap: false,
            seed: 7,
            temperature: 0.3,
            top_p: 0.9,
            top_k: 40,
            min_p: 0.05,
            repeat_penalty: 1.1,
            presence_penalty: 0.5,
            num_predict: 512,
            stop: ["</s>"]
        });
    });

    it("leaves auto GPU layers and a random seed to Ollama", () => {
        expect(params.ollamaParameters({ gpuLayers: -1, seed: -1 }, {})).toEqual({});
    });

    it("names the settings it ignores and those it cannot take per request", () => {
        expect(params.ignoredLoad("ollama", { contextLength: 8192, useMlock: true, ropeFreqScale: 2, draftModel: "qwen3:0.6b" })).toEqual(["useMlock", "ropeFreqScale", "draftModel"]);
        expect(params.notPerRequest("ollama", { temperature: 0.5, topK: 20, minP: 0.1, repeatPenalty: 1.2, jsonSchema: { type: "object" } })).toEqual(["topK", "minP", "repeatPenalty"]);
    });

    it("round-trips the server's settings through its environment", () => {
        const settings: params.EngineSettings = { flashAttention: "on", kvCacheType: "q8_0", maxLoaded: 2, keepAliveMinutes: 30, parallel: 4 };
        const env = params.ollamaEnvironment(settings);
        expect(env).toEqual({ OLLAMA_FLASH_ATTENTION: "1", OLLAMA_KV_CACHE_TYPE: "q8_0", OLLAMA_MAX_LOADED_MODELS: "2", OLLAMA_KEEP_ALIVE: "30m", OLLAMA_NUM_PARALLEL: "4" });
        expect(params.readOllamaEnvironment(env)).toEqual(settings);
    });

    it("keeps an f16 cache without flash attention, and an unset environment reads as the defaults", () => {
        expect(params.ollamaEnvironment({ ...params.DEFAULT_ENGINE_SETTINGS, flashAttention: "off", kvCacheType: "q4_0" }).OLLAMA_KV_CACHE_TYPE).toBe("f16");
        expect(params.ollamaEnvironment(params.DEFAULT_ENGINE_SETTINGS).OLLAMA_FLASH_ATTENTION).toBe("");
        expect(params.readOllamaEnvironment({})).toEqual(params.DEFAULT_ENGINE_SETTINGS);
        expect(params.readOllamaEnvironment({ OLLAMA_KV_CACHE_TYPE: "q2_k", OLLAMA_KEEP_ALIVE: "-1" })).toEqual(params.DEFAULT_ENGINE_SETTINGS);
    });
});

describe("overlayRequest", () => {
    const body = { model: "qwen3:8b", stream: true, messages: [{ role: "system", content: "You are Polar." }, { role: "user", content: "hi" }] };

    it("names the profile and asks for the usage line", () => {
        const out = params.overlayRequest(body, null, "polaris/qwen3-8b:abc");
        expect(out.model).toBe("polaris/qwen3-8b:abc");
        expect(out.stream_options).toEqual({ include_usage: true });
        expect(out.messages).toBe(body.messages);
    });

    it("lays the preset under what the request itself asked", () => {
        const out = params.overlayRequest({ ...body, temperature: 1 }, { inference: { temperature: 0.2, topP: 0.5, maxTokens: 100, stop: ["END"], seed: 3, topK: 9 }, systemPrompt: "" }, "m");
        expect(out).toMatchObject({ temperature: 1, top_p: 0.5, max_tokens: 100, stop: ["END"], seed: 3 });
        // Not on Ollama's OpenAI-compatible API: only the model's profile carries it.
        expect(out).not.toHaveProperty("top_k");
    });

    it("puts the system prompt in front of the first system message, or as one", () => {
        const first = params.overlayRequest(body, { inference: {}, systemPrompt: "Answer in Spanish." }, "m");
        expect((first.messages as { content: string }[])[0]!.content).toBe("Answer in Spanish.\n\nYou are Polar.");
        const none = params.overlayRequest({ ...body, messages: [{ role: "user", content: "hi" }] }, { inference: {}, systemPrompt: "Be brief." }, "m");
        expect((none.messages as unknown[])[0]).toEqual({ role: "system", content: "Be brief." });
        const parts = params.overlayRequest({ ...body, messages: [{ role: "system", content: [{ type: "text", text: "A" }] }] }, { inference: {}, systemPrompt: "B" }, "m");
        expect((parts.messages as { content: unknown }[])[0]!.content).toEqual([{ type: "text", text: "B" }, { type: "text", text: "A" }]);
    });

    it("asks for structured output, but never while tools are offered", () => {
        const schema = { type: "object", properties: { answer: { type: "string" } } };
        const plain = params.overlayRequest(body, { inference: { jsonSchema: schema }, systemPrompt: "" }, "m");
        expect(plain.response_format).toEqual({ type: "json_schema", json_schema: { name: "answer", schema, strict: true } });
        const tools = params.overlayRequest({ ...body, tools: [{ type: "function", function: { name: "f" } }] }, { inference: { jsonSchema: schema }, systemPrompt: "" }, "m");
        expect(tools).not.toHaveProperty("response_format");
    });
});

describe("profileFor", () => {
    it("is nothing when nothing is set", () => {
        expect(profileFor(ENGINE, "qwen3:8b", {}, {})).toEqual({ tag: null, body: null });
        expect(profileFor(ENGINE, "qwen3:8b", { useMlock: true }, {})).toEqual({ tag: null, body: null });
    });

    it("names a profile in Polaris's namespace that Ollama accepts, stable for the same settings", () => {
        const one = profileFor(ENGINE, "hf.co/bartowski/Qwen3-8B-GGUF:Q4_K_M", { contextLength: 16_384 }, { temperature: 0.2 });
        expect(one.tag).toMatch(/^polaris\/hf-bartowski-qwen3-8b-gguf-q4_k_m:[0-9a-f]{12}$/);
        expect(core.ollamaTagSchema.safeParse(one.tag).success).toBe(true);
        expect(one.body).toEqual({ model: one.tag, from: "hf.co/bartowski/Qwen3-8B-GGUF:Q4_K_M", parameters: { num_ctx: 16_384, temperature: 0.2 } });
        expect(profileFor(ENGINE, "hf.co/bartowski/Qwen3-8B-GGUF:Q4_K_M", { contextLength: 16_384 }, { temperature: 0.2 }).tag).toBe(one.tag);
        expect(profileFor(ENGINE, "hf.co/bartowski/Qwen3-8B-GGUF:Q4_K_M", { contextLength: 8192 }, { temperature: 0.2 }).tag).not.toBe(one.tag);
    });
});
