/**
 * The settings a local model server reads, shared by the dashboard (Polaris's
 * own model servers) and the desktop app (the model servers on a person's
 * computer), so both start Ollama the same way and map a model's settings to
 * the same names.
 *
 * - `EngineSettings`: what the whole Ollama server reads once, from its
 *   environment (`ollamaEnvironment`).
 * - `SamplingParams`: how one answer is written, read per request.
 * - `LocalTurnOptions`: what a Polar turn on a person's computer carries in
 *   `chat.turn.local.options` (`runner-protocol.ts`): the sampling settings
 *   and the context the model is loaded with.
 *
 * How each server reads them, from each one's own documentation:
 *
 * - Ollama's OpenAI-compatible API has no way to set the context
 *   (docs.ollama.com/api/openai-compatibility: "The OpenAI API does not have a
 *   way of setting the context size for a model"), so a turn goes to its own
 *   `/api/chat`, whose `options` take `num_ctx` and the samplers
 *   (docs.ollama.com/api/chat).
 * - LM Studio's `/v1/chat/completions` takes `top_k`, `repeat_penalty` and
 *   `seed` beside OpenAI's own (lmstudio.ai/docs/developer/openai-compat/chat-completions).
 * - vLLM takes `top_k`, `min_p` and `repetition_penalty` merged into the body
 *   (docs.vllm.ai, OpenAI-compatible server, "Extra parameters").
 * - llama.cpp's server takes its own samplers on the OpenAI-compatible route
 *   too (tools/server/README.md: "/completion-specific features ... are also
 *   supported").
 *
 * None of the last three takes a context per request: it is set when the
 * model is loaded there, by the person.
 *
 * Imports only zod, so the desktop app can bundle it alone.
 */

import { z } from "zod";

export const KV_CACHE_TYPES = ["f16", "q8_0", "q4_0"] as const;
export type KvCacheType = (typeof KV_CACHE_TYPES)[number];
export const FLASH_ATTENTION = ["auto", "on", "off"] as const;

/** The largest context anybody may ask for; the model's own and the memory narrow it. */
export const MAX_CONTEXT = 1_048_576;
export const MIN_CONTEXT = 512;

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

/** The server's environment for its settings, as Ollama's variables. Pure. */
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

/** How one answer is written: every sampler a preset or a request may set. */
export const samplingParamsSchema = z.object({
    temperature: z.number().min(0).max(2).optional(),
    topP: z.number().min(0).max(1).optional(),
    topK: z.number().int().min(0).max(1000).optional(),
    minP: z.number().min(0).max(1).optional(),
    repeatPenalty: z.number().min(0.5).max(2).optional(),
    presencePenalty: z.number().min(-2).max(2).optional(),
    frequencyPenalty: z.number().min(-2).max(2).optional(),
    maxTokens: z.number().int().min(1).max(262_144).optional(),
    stop: z.array(z.string().min(1).max(64)).max(8).optional(),
    seed: z.number().int().min(-1).max(2_147_483_647).optional()
});
export type SamplingParams = z.infer<typeof samplingParamsSchema>;

/** What a turn on a person's computer is answered with (`chat.turn.local.options`).
 *  Not strict: a key a newer server adds is dropped by an older runner, never
 *  the whole turn with it. */
export const localTurnOptionsSchema = samplingParamsSchema.extend({
    /** The context the model is loaded with. Only Ollama takes it per request. */
    contextLength: z.number().int().min(MIN_CONTEXT).max(MAX_CONTEXT).optional()
});
export type LocalTurnOptions = z.infer<typeof localTurnOptionsSchema>;

/** The load settings Ollama reads per model, in Polaris's names. */
export interface OllamaLoad {
    readonly contextLength?: number;
    readonly gpuLayers?: number;
    readonly threads?: number;
    readonly batchSize?: number;
    readonly useMmap?: boolean;
    readonly seed?: number;
}

/**
 * Load settings and inference settings in Ollama's names: a profile's
 * `parameters`, or the `options` of one `/api/chat`. Only what is set, and
 * only what Ollama reads. Pure.
 */
export function ollamaParameters(load: OllamaLoad, inference: SamplingParams): Record<string, number | boolean | string[]> {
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

/** The OpenAI-compatible servers a turn can name, besides Ollama (the runner
 *  protocol's list without it; spelled out so this file imports only zod). */
export type OpenAiCompatibleServer =
    | "lmstudio"
    | "vllm"
    | "llamacpp"
    | "jan"
    | "gpt4all"
    | "koboldcpp"
    | "localai"
    | "textgen"
    | "tabbyapi"
    | "aphrodite"
    | "sglang";

/** The servers whose own samplers are sent, as their documentation names them
 *  (see the top of this file). Every other one gets OpenAI's fields only: an
 *  extra field a server does not document can be refused with the whole turn. */
const OWN_SAMPLERS: ReadonlySet<OpenAiCompatibleServer> = new Set(["lmstudio", "vllm", "llamacpp"]);

/**
 * The fields of an OpenAI-compatible `/v1/chat/completions` body for these
 * settings on one server: OpenAI's own for every server, and each server's
 * own sampler names only where its documentation lists them (see the top of
 * this file). The context is not among them. Pure.
 */
export function openAiSamplingFields(server: OpenAiCompatibleServer, sampling: SamplingParams): Record<string, number | string[]> {
    const out: Record<string, number | string[]> = {};
    if (sampling.temperature !== undefined) out.temperature = sampling.temperature;
    if (sampling.topP !== undefined) out.top_p = sampling.topP;
    if (sampling.presencePenalty !== undefined) out.presence_penalty = sampling.presencePenalty;
    if (sampling.frequencyPenalty !== undefined) out.frequency_penalty = sampling.frequencyPenalty;
    if (sampling.maxTokens !== undefined) out.max_tokens = sampling.maxTokens;
    if (sampling.stop?.length) out.stop = [...sampling.stop];
    if (sampling.seed !== undefined && sampling.seed >= 0) out.seed = sampling.seed;
    if (!OWN_SAMPLERS.has(server)) return out;
    if (sampling.topK !== undefined) out.top_k = sampling.topK;
    if (sampling.minP !== undefined && server !== "lmstudio") out.min_p = sampling.minP;
    if (sampling.repeatPenalty !== undefined) {
        if (server === "vllm") out.repetition_penalty = sampling.repeatPenalty;
        else out.repeat_penalty = sampling.repeatPenalty;
    }
    return out;
}

/** The settings that read, field by field: one out of range is dropped, never the rest with it. Pure. */
export function readLocalTurnOptions(raw: unknown): LocalTurnOptions {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const shape = localTurnOptionsSchema.shape;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(shape) as (keyof typeof shape)[]) {
        const value = (raw as Record<string, unknown>)[key];
        if (value === undefined) continue;
        const parsed = shape[key].safeParse(value);
        if (parsed.success && parsed.data !== undefined) out[key] = parsed.data;
    }
    return out as LocalTurnOptions;
}
