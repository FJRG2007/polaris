/**
 * What a local model is loaded with and answers with - LM Studio's load
 * settings and inference presets - validated, clamped to the machine it runs
 * on, and mapped to what the model server actually reads.
 *
 * Polaris runs Ollama on its servers (`server-models/`). Ollama reads the load
 * settings per model through a profile Polaris creates for it (`/api/create`
 * with `from` and `parameters`, see `profile.ts`), reads a few inference
 * settings per request on its OpenAI-compatible API, and reads flash attention
 * and the KV cache's type once for the whole server, from its environment.
 *
 * A model downloaded from Hugging Face can be run by llama.cpp instead: a
 * `llama-server` of its own, started with every load setting as a flag
 * (`llama-args.ts`), which is what makes speculative decoding, mlock, RoPE and
 * a per-model KV cache real. It reads every sampling setting per request.
 *
 * A model downloaded from Hugging Face as safetensors runs on vLLM or SGLang
 * (`serving-args.ts`): one container per model, the whole model on the
 * server's NVIDIA cards, batching many answers at once. They read the
 * context, the KV cache's type and the seed at start, and every sampling
 * setting per request.
 *
 * What an engine does not read at all is said on screen, never silently
 * dropped: `ENGINE_SUPPORT` is the one table both the mapping and the screen use.
 *
 * Pure: imports only zod.
 */

import { z } from "zod";

export const ENGINES = ["ollama", "llamacpp", "vllm", "sglang"] as const;
export type Engine = (typeof ENGINES)[number];

export const KV_CACHE_TYPES = ["f16", "q8_0", "q4_0"] as const;
export type KvCacheType = (typeof KV_CACHE_TYPES)[number];
export const FLASH_ATTENTION = ["auto", "on", "off"] as const;

/** The largest context anybody may ask for; the model's own and the memory narrow it. */
export const MAX_CONTEXT = 1_048_576;
export const MIN_CONTEXT = 512;

export const loadParamsSchema = z
    .object({
        contextLength: z.number().int().min(MIN_CONTEXT).max(MAX_CONTEXT).optional(),
        /** Layers on the GPU; -1 is "as many as fit", the server's own choice. */
        gpuLayers: z.number().int().min(-1).max(1024).optional(),
        threads: z.number().int().min(1).max(512).optional(),
        batchSize: z.number().int().min(16).max(16_384).optional(),
        seed: z.number().int().min(-1).max(2_147_483_647).optional(),
        useMmap: z.boolean().optional(),
        useMlock: z.boolean().optional(),
        ropeFreqBase: z.number().min(1).max(100_000_000).optional(),
        ropeFreqScale: z.number().min(0.001).max(100).optional(),
        /** A smaller model of the same family that drafts tokens the main one checks. */
        draftModel: z.string().min(1).max(240).optional(),
        /** Most and fewest tokens the draft model proposes at a time. */
        draftMax: z.number().int().min(1).max(64).optional(),
        draftMin: z.number().int().min(0).max(64).optional(),
        /** Per model where the engine allows it; else the server's own (`EngineSettings`). */
        flashAttention: z.enum(FLASH_ATTENTION).optional(),
        kvCacheType: z.enum(KV_CACHE_TYPES).optional()
    })
    .strict();
export type LoadParams = z.infer<typeof loadParamsSchema>;

/** Settings the whole model server reads once, from its environment. */
export const engineSettingsSchema = z
    .object({
        flashAttention: z.enum(FLASH_ATTENTION).default("auto"),
        kvCacheType: z.enum(KV_CACHE_TYPES).default("f16"),
        /** Models held in memory at once; 0 is the server's own choice. */
        maxLoaded: z.number().int().min(0).max(16).default(0),
        /** Minutes a model stays loaded after its last answer, unless its own setting says otherwise. */
        keepAliveMinutes: z.number().int().min(0).max(1440).default(5),
        /** Answers worked on at once per model. */
        parallel: z.number().int().min(1).max(16).default(1)
    })
    .strict();
export type EngineSettings = z.infer<typeof engineSettingsSchema>;
export const DEFAULT_ENGINE_SETTINGS: EngineSettings = engineSettingsSchema.parse({});

/** The largest JSON schema a preset may carry for structured output. */
export const JSON_SCHEMA_MAX_CHARS = 16_000;

const jsonSchemaSchema = z
    .record(z.string(), z.unknown())
    .refine((value) => JSON.stringify(value).length <= JSON_SCHEMA_MAX_CHARS, { message: "too-large" })
    .refine((value) => value.type === "object" || value.type === "array" || "properties" in value || "$ref" in value || "anyOf" in value, {
        message: "not-a-schema"
    });

export const inferenceParamsSchema = z
    .object({
        temperature: z.number().min(0).max(2).optional(),
        topP: z.number().min(0).max(1).optional(),
        topK: z.number().int().min(0).max(1000).optional(),
        minP: z.number().min(0).max(1).optional(),
        repeatPenalty: z.number().min(0.5).max(2).optional(),
        presencePenalty: z.number().min(-2).max(2).optional(),
        frequencyPenalty: z.number().min(-2).max(2).optional(),
        maxTokens: z.number().int().min(1).max(262_144).optional(),
        stop: z.array(z.string().min(1).max(64)).max(8).optional(),
        seed: z.number().int().min(-1).max(2_147_483_647).optional(),
        /** Structured output: every answer is JSON matching this schema. */
        jsonSchema: jsonSchemaSchema.optional()
    })
    .strict();
export type InferenceParams = z.infer<typeof inferenceParamsSchema>;

export const SYSTEM_PROMPT_MAX = 8_000;
export const PRESET_NAME_MAX = 60;

export const presetSchema = z
    .object({
        name: z.string().trim().min(1).max(PRESET_NAME_MAX),
        inference: inferenceParamsSchema.default({}),
        systemPrompt: z.string().max(SYSTEM_PROMPT_MAX).default("")
    })
    .strict();
export type PresetInput = z.infer<typeof presetSchema>;

/** What an administrator sets for one model on a model server. */
export const modelSettingSchema = z
    .object({
        /** Whether the picker offers it at all. */
        offered: z.boolean().default(true),
        /** Loaded on its first answer; off, it is offered only while loaded. */
        loadOnDemand: z.boolean().default(true),
        /** Minutes unused before it is unloaded; 0 is the server's own time. */
        idleMinutes: z.number().int().min(0).max(1440).default(0),
        /** The engine that runs it; absent is Ollama, as every model set up before llama.cpp. */
        engine: z.enum(ENGINES).optional(),
        load: loadParamsSchema.default({}),
        inference: inferenceParamsSchema.default({}),
        systemPrompt: z.string().max(SYSTEM_PROMPT_MAX).default("")
    })
    .strict();
export type ModelSettingInput = z.infer<typeof modelSettingSchema>;

/** A stored JSON column as params, or nothing when it does not read. Pure. */
export function readLoadParams(raw: unknown): LoadParams {
    const parsed = loadParamsSchema.safeParse(raw ?? {});
    return parsed.success ? parsed.data : {};
}

/** A stored JSON column as inference params, or nothing when it does not read. Pure. */
export function readInference(raw: unknown): InferenceParams {
    const parsed = inferenceParamsSchema.safeParse(raw ?? {});
    return parsed.success ? parsed.data : {};
}

export type LoadKey = keyof LoadParams;
export type InferenceKey = keyof InferenceParams;

/**
 * How each engine reads each setting:
 * - `model`: per model, baked into the profile it loads.
 * - `request`: on every answer, from the request itself.
 * - `server`: once for the whole server (`EngineSettings`), not per model.
 * - `ignored`: not read at all.
 */
export type Reach = "model" | "request" | "model+request" | "server" | "ignored";

/** What vLLM and SGLang read: a few settings at start, every sampler per request. */
const SERVING_SUPPORT: { load: Record<LoadKey, Reach>; inference: Record<InferenceKey, Reach> } = {
    load: {
        contextLength: "model",
        // The whole model is on the cards, always: there are no layers to place.
        gpuLayers: "ignored",
        threads: "ignored",
        batchSize: "ignored",
        seed: "model",
        useMmap: "ignored",
        useMlock: "ignored",
        ropeFreqBase: "ignored",
        ropeFreqScale: "ignored",
        draftModel: "ignored",
        draftMax: "ignored",
        draftMin: "ignored",
        // Their attention kernels are always the fast ones.
        flashAttention: "ignored",
        kvCacheType: "model"
    },
    inference: {
        temperature: "model+request",
        topP: "model+request",
        topK: "model+request",
        minP: "model+request",
        repeatPenalty: "model+request",
        presencePenalty: "model+request",
        frequencyPenalty: "model+request",
        maxTokens: "model+request",
        stop: "model+request",
        seed: "model+request",
        jsonSchema: "request"
    }
};

export const ENGINE_SUPPORT: Record<Engine, { load: Record<LoadKey, Reach>; inference: Record<InferenceKey, Reach> }> = {
    ollama: {
        load: {
            contextLength: "model",
            gpuLayers: "model",
            threads: "model",
            batchSize: "model",
            seed: "model",
            useMmap: "model",
            // Ollama dropped `use_mlock` and reads RoPE from the GGUF itself.
            useMlock: "ignored",
            ropeFreqBase: "ignored",
            ropeFreqScale: "ignored",
            // Ollama has no speculative decoding.
            draftModel: "ignored",
            draftMax: "ignored",
            draftMin: "ignored",
            // Read once for the whole server, from its environment.
            flashAttention: "server",
            kvCacheType: "server"
        },
        inference: {
            temperature: "model+request",
            topP: "model+request",
            // Not on Ollama's OpenAI-compatible API: only as the model's default.
            topK: "model",
            minP: "model",
            repeatPenalty: "model",
            presencePenalty: "model+request",
            frequencyPenalty: "model+request",
            maxTokens: "model+request",
            stop: "model+request",
            seed: "model+request",
            jsonSchema: "request"
        }
    },
    // Every load setting is one of `llama-server`'s flags (`llama-args.ts`); a
    // model's defaults and a person's preset both ride each request, which
    // llama-server reads whole, top-k and min-p included.
    llamacpp: {
        load: {
            contextLength: "model",
            gpuLayers: "model",
            threads: "model",
            batchSize: "model",
            seed: "model",
            useMmap: "model",
            useMlock: "model",
            ropeFreqBase: "model",
            ropeFreqScale: "model",
            draftModel: "model",
            draftMax: "model",
            draftMin: "model",
            flashAttention: "model",
            kvCacheType: "model"
        },
        inference: {
            temperature: "model+request",
            topP: "model+request",
            topK: "model+request",
            minP: "model+request",
            repeatPenalty: "model+request",
            presencePenalty: "model+request",
            frequencyPenalty: "model+request",
            maxTokens: "model+request",
            stop: "model+request",
            seed: "model+request",
            jsonSchema: "request"
        }
    },
    vllm: SERVING_SUPPORT,
    sglang: SERVING_SUPPORT
};

/** The engine a stored value names; anything else is Ollama. Pure. */
export function engineOf(value: unknown): Engine {
    return (ENGINES as readonly unknown[]).includes(value) ? (value as Engine) : "ollama";
}

/** Whether an engine runs a safetensors snapshot rather than a GGUF file. Pure. */
export function isServingEngine(engine: Engine): engine is "vllm" | "sglang" {
    return engine === "vllm" || engine === "sglang";
}

/** The load settings an engine does not read, of those set. Pure. */
export function ignoredLoad(engine: Engine, params: LoadParams): LoadKey[] {
    return (Object.keys(params) as LoadKey[]).filter((key) => params[key] !== undefined && ENGINE_SUPPORT[engine].load[key] === "ignored");
}

/** The inference settings a person's preset sets that the engine cannot take per request. Pure. */
export function notPerRequest(engine: Engine, params: InferenceParams): InferenceKey[] {
    return (Object.keys(params) as InferenceKey[]).filter((key) => {
        const reach = ENGINE_SUPPORT[engine].inference[key];
        return params[key] !== undefined && reach !== "request" && reach !== "model+request";
    });
}

// ---- Ollama ---------------------------------------------------------------------

/**
 * The `parameters` of an Ollama profile: load settings and the model's default
 * inference settings, in Ollama's names. Only what is set, and only what
 * Ollama reads. Pure.
 */
export function ollamaParameters(load: LoadParams, inference: InferenceParams): Record<string, number | boolean | string[]> {
    const out: Record<string, number | boolean | string[]> = {};
    if (load.contextLength !== undefined) out.num_ctx = load.contextLength;
    if (load.gpuLayers !== undefined && load.gpuLayers >= 0) out.num_gpu = load.gpuLayers;
    if (load.threads !== undefined) out.num_thread = load.threads;
    if (load.batchSize !== undefined) out.num_batch = load.batchSize;
    if (load.useMmap !== undefined) out.use_mmap = load.useMmap;
    const seed = inference.seed ?? load.seed;
    if (seed !== undefined && seed >= 0) out.seed = seed;
    if (inference.temperature !== undefined) out.temperature = inference.temperature;
    if (inference.topP !== undefined) out.top_p = inference.topP;
    if (inference.topK !== undefined) out.top_k = inference.topK;
    if (inference.minP !== undefined) out.min_p = inference.minP;
    if (inference.repeatPenalty !== undefined) out.repeat_penalty = inference.repeatPenalty;
    if (inference.presencePenalty !== undefined) out.presence_penalty = inference.presencePenalty;
    if (inference.frequencyPenalty !== undefined) out.frequency_penalty = inference.frequencyPenalty;
    if (inference.maxTokens !== undefined) out.num_predict = inference.maxTokens;
    if (inference.stop?.length) out.stop = [...inference.stop];
    return out;
}

/** The server's environment for its settings, as the engine app's variables. Pure. */
export function ollamaEnvironment(settings: EngineSettings): Record<string, string> {
    return {
        // "auto" is the variable left empty: Ollama then turns it on where the model supports it.
        OLLAMA_FLASH_ATTENTION: settings.flashAttention === "off" ? "0" : settings.flashAttention === "on" ? "1" : "",
        // A quantized cache needs flash attention; Ollama falls back to f16 without it.
        OLLAMA_KV_CACHE_TYPE: settings.flashAttention === "off" ? "f16" : settings.kvCacheType,
        OLLAMA_MAX_LOADED_MODELS: String(settings.maxLoaded),
        OLLAMA_KEEP_ALIVE: `${settings.keepAliveMinutes}m`,
        OLLAMA_NUM_PARALLEL: String(settings.parallel)
    };
}

/** The settings an engine's stored variables describe, defaults for anything unset. Pure. */
export function readOllamaEnvironment(env: Readonly<Record<string, string | undefined>>): EngineSettings {
    const flash = env.OLLAMA_FLASH_ATTENTION;
    const kv = env.OLLAMA_KV_CACHE_TYPE;
    const minutes = /^(\d+)m$/.exec(env.OLLAMA_KEEP_ALIVE ?? "")?.[1];
    const parsed = engineSettingsSchema.safeParse({
        flashAttention: flash === "0" || flash === "false" ? "off" : flash === "1" || flash === "true" ? "on" : "auto",
        kvCacheType: (KV_CACHE_TYPES as readonly string[]).includes(kv ?? "") ? kv : "f16",
        maxLoaded: Number(env.OLLAMA_MAX_LOADED_MODELS ?? 0) || 0,
        keepAliveMinutes: minutes !== undefined ? Number(minutes) : 5,
        parallel: Number(env.OLLAMA_NUM_PARALLEL ?? 1) || 1
    });
    return parsed.success ? parsed.data : DEFAULT_ENGINE_SETTINGS;
}

/**
 * The body of one answer to Ollama's OpenAI-compatible API with a person's
 * inference settings and system prompt laid over it: the settings the request
 * itself carries win (a gateway caller who asked for a temperature gets it),
 * then the person's preset; the model's own defaults are in its profile. The
 * system prompt goes in front of the first system message, or as one. Pure.
 */
export function overlayRequest(
    body: Record<string, unknown>,
    preset: { inference: InferenceParams; systemPrompt: string } | null,
    model: string,
    engine: Engine = "ollama"
): Record<string, unknown> {
    const out: Record<string, unknown> = { ...body, model };
    if (out.stream === true) {
        // The usage line is what tokens per second is measured from.
        out.stream_options = { ...(typeof out.stream_options === "object" && out.stream_options !== null ? out.stream_options : {}), include_usage: true };
    }
    if (!preset) return out;
    const { inference } = preset;
    const unset = (key: string) => out[key] === undefined || out[key] === null;
    if (inference.temperature !== undefined && unset("temperature")) out.temperature = inference.temperature;
    if (inference.topP !== undefined && unset("top_p")) out.top_p = inference.topP;
    if (inference.presencePenalty !== undefined && unset("presence_penalty")) out.presence_penalty = inference.presencePenalty;
    if (inference.frequencyPenalty !== undefined && unset("frequency_penalty")) out.frequency_penalty = inference.frequencyPenalty;
    if (inference.maxTokens !== undefined && unset("max_tokens") && unset("max_completion_tokens")) out.max_tokens = inference.maxTokens;
    if (inference.stop?.length && unset("stop")) out.stop = [...inference.stop];
    if (inference.seed !== undefined && inference.seed >= 0 && unset("seed")) out.seed = inference.seed;
    // llama-server reads its own samplers on the OpenAI-compatible route too;
    // Ollama's drops them there, and has them from the profile instead.
    if (engine === "llamacpp") {
        if (inference.topK !== undefined && unset("top_k")) out.top_k = inference.topK;
        if (inference.minP !== undefined && unset("min_p")) out.min_p = inference.minP;
        if (inference.repeatPenalty !== undefined && unset("repeat_penalty")) out.repeat_penalty = inference.repeatPenalty;
    }
    // vLLM and SGLang take the same samplers as extra fields, the penalty under its Transformers name.
    if (isServingEngine(engine)) {
        if (inference.topK !== undefined && unset("top_k")) out.top_k = inference.topK;
        if (inference.minP !== undefined && unset("min_p")) out.min_p = inference.minP;
        if (inference.repeatPenalty !== undefined && unset("repetition_penalty")) out.repetition_penalty = inference.repeatPenalty;
    }
    // Structured output only where the call is not using tools: a schema on
    // every answer would stop the model from ever calling one.
    const tools = Array.isArray(out.tools) && out.tools.length > 0;
    if (inference.jsonSchema && unset("response_format") && !tools) {
        out.response_format = { type: "json_schema", json_schema: { name: "answer", schema: inference.jsonSchema, strict: true } };
    }
    const system = preset.systemPrompt.trim();
    if (system && Array.isArray(out.messages)) {
        const messages = [...(out.messages as unknown[])];
        const first = messages.findIndex((message) => (message as { role?: unknown } | null)?.role === "system");
        if (first >= 0) {
            const message = messages[first] as { role: string; content?: unknown };
            const content = typeof message.content === "string" ? `${system}\n\n${message.content}` : message.content;
            messages[first] = { ...message, content: typeof content === "string" ? content : system };
            if (typeof message.content !== "string" && Array.isArray(message.content)) {
                messages[first] = { ...message, content: [{ type: "text", text: system }, ...(message.content as unknown[])] };
            }
        } else {
            messages.unshift({ role: "system", content: system });
        }
        out.messages = messages;
    }
    return out;
}
