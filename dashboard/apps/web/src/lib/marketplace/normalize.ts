/**
 * Turns each source's payload into marketplace rows. Every schema is tolerant:
 * a field a source drops or renames empties that field on the card, it never
 * fails the whole refresh. Nothing is filled in that the source did not say.
 */

import { z } from "zod";
import { isRepoId, paramsOf } from "@/lib/polar/local-models/hf";

export type MarketKind = "text" | "voice" | "tts" | "stt" | "image" | "embedding" | "other";

export interface MarketRow {
    id: string;
    source: string;
    modelId: string;
    maker: string;
    name: string;
    description: string;
    inputs: string;
    outputs: string;
    kind: MarketKind;
    contextTokens: number | null;
    /** Only as published; absent from a source that never says (left as stored). */
    maxOutputTokens?: number | null;
    maxInputTokens?: number | null;
    priceIn: number | null;
    priceOut: number | null;
    /** USD per million prompt tokens read from the provider's cache. */
    priceCachedIn?: number | null;
    tokensPerSec: number | null;
    speedSource: string;
    openWeights: boolean;
    uncensored: boolean;
    license: string;
    tags: string;
    score: number | null;
    scoreSource: string;
    hosts: string;
    downloads: number;
    /** Billions of parameters, from the name; left as stored when a source does not say. */
    paramsB?: number | null;
    /** The parameter count is the publisher's own (safetensors or GGUF), not read off the name. */
    paramsPublished?: boolean;
    /** The Hugging Face repository holding the weights, "" when the source does not say. */
    weightsRepo?: string;
    releasedAt: Date | null;
}

const UNCENSORED = /\b(uncensored|abliterated|abliteration|unfiltered)\b|-abliterated|-uncensored/i;

/** Only a publisher's own tag or the model's name counts; nothing is inferred. */
export function looksUncensored(...texts: string[]): boolean {
    return texts.some((text) => UNCENSORED.test(text));
}

export function wrapList(items: readonly string[]): string {
    const seen = [
        ...new Set(items.map((item) => item.trim().toLowerCase().replace(/,/g, "")).filter(Boolean))
    ];
    return seen.length === 0 ? "" : `,${seen.join(",")},`;
}

function clean(text: string | null | undefined, max: number): string {
    return (text ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function num(value: unknown): number | null {
    const parsed = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
    return typeof parsed === "number" && Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/** A token count: a positive whole number that fits the column, else unknown. */
function tokens(value: unknown): number | null {
    const parsed = num(value);
    return parsed !== null && parsed > 0 && parsed <= 2_147_483_647 ? Math.floor(parsed) : null;
}

/** The capabilities a source says a model has, as the stored tags the filters read. Pure. */
function capabilityTags(said: Record<string, boolean | undefined>): string {
    return wrapList(Object.keys(said).filter((tag) => said[tag]));
}

/** What the same model offered by several providers has in common: its id after the last "/", lower-cased. Pure. */
export function modelKeyOf(modelId: string): string {
    return modelId.slice(modelId.lastIndexOf("/") + 1).toLowerCase();
}

function date(value: unknown): Date | null {
    if (typeof value === "number" && Number.isFinite(value)) {
        const parsed = new Date(value * 1000);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
    }
    if (typeof value !== "string" || value === "") return null;
    const parsed = new Date(value.length === 7 ? `${value}-01` : value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function kindOf(inputs: readonly string[], outputs: readonly string[]): MarketKind {
    if (outputs.includes("embedding") || outputs.includes("embeddings")) return "embedding";
    if (outputs.includes("image") && !outputs.includes("text")) return "image";
    if (outputs.includes("audio") && !outputs.includes("text")) return "tts";
    if (outputs.includes("audio") && outputs.includes("text")) return "voice";
    if (inputs.includes("audio") && outputs.length === 1 && outputs[0] === "text") return "stt";
    return outputs.includes("text") || outputs.length === 0 ? "text" : "other";
}

// models.dev: { provider: { name, models: { id: { ... } } } }
const devModel = z.object({
    id: z.string().optional(),
    name: z.string().optional(),
    release_date: z.string().optional(),
    open_weights: z.boolean().optional(),
    tool_call: z.boolean().optional().catch(undefined),
    reasoning: z.boolean().optional().catch(undefined),
    structured_output: z.boolean().optional().catch(undefined),
    status: z.string().optional().catch(undefined),
    limit: z
        .object({
            context: z.number().optional(),
            output: z.number().optional(),
            input: z.number().optional()
        })
        .partial()
        .optional(),
    cost: z
        .object({
            input: z.number().optional(),
            output: z.number().optional(),
            cache_read: z.number().optional()
        })
        .partial()
        .optional(),
    modalities: z
        .object({ input: z.array(z.string()).optional(), output: z.array(z.string()).optional() })
        .partial()
        .optional()
});
const devProvider = z.object({
    name: z.string().optional(),
    models: z.record(z.string(), z.unknown()).optional()
});

export function normalizeModelsDev(payload: unknown): MarketRow[] {
    const providers = z.record(z.string(), z.unknown()).safeParse(payload);
    if (!providers.success) return [];
    const rows: MarketRow[] = [];
    for (const [slug, rawProvider] of Object.entries(providers.data)) {
        const provider = devProvider.safeParse(rawProvider);
        if (!provider.success) continue;
        for (const [key, raw] of Object.entries(provider.data.models ?? {})) {
            const model = devModel.safeParse(raw);
            if (!model.success) continue;
            const id = model.data.id ?? key;
            const inputs = model.data.modalities?.input ?? ["text"];
            const outputs = model.data.modalities?.output ?? ["text"];
            const name = clean(model.data.name ?? id, 120);
            rows.push({
                id: `models.dev:${slug}/${id}`.slice(0, 300),
                source: "models.dev",
                modelId: id,
                maker: clean(provider.data.name ?? slug, 80),
                name,
                description: "",
                inputs: wrapList(inputs),
                outputs: wrapList(outputs),
                kind: kindOf(inputs, outputs),
                contextTokens: num(model.data.limit?.context),
                maxOutputTokens: tokens(model.data.limit?.output),
                maxInputTokens: tokens(model.data.limit?.input),
                priceIn: num(model.data.cost?.input),
                priceOut: num(model.data.cost?.output),
                priceCachedIn: num(model.data.cost?.cache_read),
                tokensPerSec: null,
                speedSource: "",
                openWeights: model.data.open_weights === true,
                uncensored: looksUncensored(name, id),
                paramsB: paramsOf(null, id),
                license: "",
                tags: capabilityTags({
                    tools: model.data.tool_call,
                    reasoning: model.data.reasoning,
                    "structured-output": model.data.structured_output,
                    deprecated: model.data.status === "deprecated"
                }),
                score: null,
                scoreSource: "",
                hosts: "",
                downloads: 0,
                releasedAt: date(model.data.release_date)
            });
        }
    }
    return rows;
}

// OpenRouter: { data: [ { id, name, created, description, context_length,
//   architecture: { input_modalities, output_modalities },
//   pricing: { prompt, completion, input_cache_read },
//   top_provider: { max_completion_tokens } } ] }
// Prices are USD per token as strings; the card shows per million.
const routerModel = z.object({
    id: z.string(),
    name: z.string().optional(),
    created: z.number().optional(),
    description: z.string().nullish(),
    context_length: z.number().nullish(),
    is_open_weight: z.boolean().nullish(),
    hugging_face_id: z.string().nullish(),
    supported_parameters: z.array(z.string()).nullish().catch(null),
    expiration_date: z.string().nullish().catch(null),
    architecture: z
        .object({
            input_modalities: z.array(z.string()).optional(),
            output_modalities: z.array(z.string()).optional()
        })
        .partial()
        .nullish(),
    pricing: z
        .object({ prompt: z.unknown(), completion: z.unknown(), input_cache_read: z.unknown() })
        .partial()
        .nullish(),
    top_provider: z.object({ max_completion_tokens: z.unknown() }).partial().nullish()
});

function perMillion(perToken: unknown): number | null {
    const value = num(perToken);
    return value === null ? null : Math.round(value * 1_000_000 * 1e6) / 1e6;
}

export function normalizeOpenRouter(payload: unknown): MarketRow[] {
    const list = z.object({ data: z.array(z.unknown()) }).safeParse(payload);
    if (!list.success) return [];
    const rows: MarketRow[] = [];
    for (const raw of list.data.data) {
        const model = routerModel.safeParse(raw);
        if (!model.success) continue;
        const inputs = model.data.architecture?.input_modalities ?? ["text"];
        const outputs = model.data.architecture?.output_modalities ?? ["text"];
        const name = clean(model.data.name ?? model.data.id, 120);
        const accepts = new Set(model.data.supported_parameters ?? []);
        rows.push({
            id: `openrouter:${model.data.id}`.slice(0, 300),
            source: "openrouter",
            modelId: model.data.id,
            maker: clean(name.includes(":") ? name.split(":")[0] : model.data.id.split("/")[0], 80),
            name,
            description: clean(model.data.description, 400),
            inputs: wrapList(inputs),
            outputs: wrapList(outputs),
            kind: kindOf(inputs, outputs),
            contextTokens: num(model.data.context_length),
            maxOutputTokens: tokens(model.data.top_provider?.max_completion_tokens),
            maxInputTokens: null,
            priceIn: perMillion(model.data.pricing?.prompt),
            priceOut: perMillion(model.data.pricing?.completion),
            priceCachedIn: perMillion(model.data.pricing?.input_cache_read),
            tokensPerSec: null,
            speedSource: "",
            openWeights: model.data.is_open_weight === true,
            uncensored: looksUncensored(name, model.data.id),
            paramsB: paramsOf(null, model.data.id),
            weightsRepo: repoIdOf(model.data.hugging_face_id),
            license: "",
            tags: capabilityTags({
                tools: accepts.has("tools"),
                reasoning: accepts.has("reasoning"),
                "structured-output": accepts.has("structured_outputs"),
                // OpenRouter dates a model it is about to stop serving.
                deprecated: Boolean(model.data.expiration_date)
            }),
            score: null,
            scoreSource: "",
            hosts: "",
            downloads: 0,
            releasedAt: date(model.data.created)
        });
    }
    return rows;
}

// Hugging Face Hub: [ { id, pipeline_tag, tags, downloads, createdAt, safetensors, gguf, cardData } ]
// The last three only when the list asks for them (`HUB_EXPAND`).
const hubModel = z.object({
    id: z.string(),
    pipeline_tag: z.string().nullish(),
    tags: z.array(z.string()).optional(),
    downloads: z.number().optional(),
    createdAt: z.string().optional(),
    safetensors: z.object({ total: z.unknown() }).partial().passthrough().nullish().catch(null),
    gguf: z
        .object({ total: z.unknown(), context_length: z.unknown() })
        .partial()
        .passthrough()
        .nullish()
        .catch(null),
    cardData: z.object({ license: z.unknown() }).partial().passthrough().nullish().catch(null)
});

/** The fields the Hub's model list is asked to include: with `expand` it returns only those named. */
export const HUB_EXPAND = [
    "pipeline_tag",
    "tags",
    "downloads",
    "createdAt",
    "safetensors",
    "gguf",
    "cardData"
] as const;

/** What each task takes in and gives out, as the Hub files it; a task that says neither stays unknown. */
const HUB_MODALITIES: Readonly<Record<string, readonly [readonly string[], readonly string[]]>> = {
    "text-generation": [["text"], ["text"]],
    "image-text-to-text": [["text", "image"], ["text"]],
    "text-to-speech": [["text"], ["audio"]],
    "automatic-speech-recognition": [["audio"], ["text"]],
    "text-to-image": [["text"], ["image"]],
    "audio-text-to-text": [["audio", "text"], ["text"]],
    "audio-to-audio": [["audio"], ["audio"]]
};

/** A Hub repository id ("owner/name"), or "" when the value is not one. Pure. */
export function repoIdOf(value: unknown): string {
    return isRepoId(value) ? value : "";
}

/** A parameter total as published (safetensors or GGUF), in billions; null when there is none. Pure. */
export function publishedParams(...totals: unknown[]): number | null {
    for (const total of totals) {
        const value = num(total);
        if (value !== null && value > 1e6) return Math.round((value / 1e9) * 100) / 100;
    }
    return null;
}

/** A license as the card data names it: one short identifier, else "". Pure. */
function licenseOf(value: unknown): string {
    const first = Array.isArray(value) ? value[0] : value;
    return typeof first === "string" ? clean(first, 60) : "";
}

const HUB_KIND: Readonly<Record<string, MarketKind>> = {
    "text-generation": "text",
    "image-text-to-text": "text",
    "text-to-speech": "tts",
    "automatic-speech-recognition": "stt",
    "text-to-image": "image",
    "audio-text-to-text": "voice",
    "audio-to-audio": "voice",
    "any-to-any": "voice"
};

export const HUB_PIPELINES = Object.keys(HUB_KIND);

/** Stamped on a Hub model that Inference Providers serves (the Hub's `inference_provider` filter). */
export const HF_ROUTER_HOST = "hfrouter";

/** `served`: the list came from `?inference_provider=all`, so every model in it is served by a provider. */
export function normalizeHub(payload: unknown, served = false): MarketRow[] {
    const list = z.array(z.unknown()).safeParse(payload);
    if (!list.success) return [];
    const rows: MarketRow[] = [];
    for (const raw of list.data) {
        const model = hubModel.safeParse(raw);
        if (!model.success) continue;
        const kind = HUB_KIND[model.data.pipeline_tag ?? ""];
        if (!kind) continue;
        const tags = model.data.tags ?? [];
        const [maker, ...rest] = model.data.id.split("/");
        const name = rest.length > 0 ? rest.join("/") : model.data.id;
        const license =
            tags.find((tag) => tag.startsWith("license:"))?.slice(8) ??
            licenseOf(model.data.cardData?.license);
        const plain = tags.filter((tag) => !tag.includes(":"));
        const [inputs, outputs] = HUB_MODALITIES[model.data.pipeline_tag ?? ""] ?? [[], []];
        const published = publishedParams(model.data.gguf?.total, model.data.safetensors?.total);
        rows.push({
            id: `huggingface:${model.data.id}`.slice(0, 300),
            source: "huggingface",
            modelId: model.data.id,
            maker: clean(rest.length > 0 ? maker : "", 80),
            name: clean(name, 120),
            description: "",
            inputs: wrapList(inputs),
            outputs: wrapList(outputs),
            kind,
            contextTokens: tokens(model.data.gguf?.context_length),
            maxOutputTokens: null,
            maxInputTokens: null,
            priceIn: null,
            priceOut: null,
            priceCachedIn: null,
            tokensPerSec: null,
            speedSource: "",
            openWeights: true,
            uncensored: looksUncensored(model.data.id, ...plain),
            license: clean(license, 60),
            tags: wrapList(plain.filter((tag) => tag.length <= 30).slice(0, 12)),
            score: null,
            scoreSource: "",
            hosts: served ? `,huggingface,${HF_ROUTER_HOST},` : ",huggingface,",
            downloads: Math.max(0, Math.floor(model.data.downloads ?? 0)),
            paramsB: published ?? paramsOf(null, model.data.id),
            paramsPublished: published !== null,
            weightsRepo: repoIdOf(model.data.id),
            releasedAt: date(model.data.createdAt)
        });
    }
    return rows;
}
