/**
 * Local models: what a computer has (`LocalHardware`), the models Polaris
 * offers to put on it (`ModelCatalogue`), and whether each one fits.
 *
 * The catalog is a JSON manifest kept in this repository
 * (`catalogue.json`, next to this file). The dashboard reads the newest one
 * from `LOCAL_MODEL_CATALOGUE_URL` and falls back to the copy bundled here,
 * so a new model reaches every install without a host release. Every tag in
 * it is an Ollama registry tag; the registry checks each blob's digest itself
 * when the runtime pulls it, so the manifest only chooses what to offer and
 * how large it is.
 *
 * The fit is an estimate, the same shape LM Studio's "full GPU offload /
 * partial / likely too large" hint, llmfit and Ollama's own memory estimate
 * (`llm/memory.go`) converge on: the weights plus a KV cache for the planned
 * context plus a fixed overhead, placed on the GPU first and the rest in RAM,
 * and a speed class from memory bandwidth over the bytes read per token
 * (token generation is bandwidth-bound). It never claims more than that: the
 * screen says "estimated".
 *
 * This module imports only zod, so the desktop app can bundle it alone.
 */

import { z } from "zod";
import seed from "./catalogue.json" with { type: "json" };

/** Where the newest catalog is read from. Updated by a commit to main. */
export const LOCAL_MODEL_CATALOGUE_URL =
    "https://raw.githubusercontent.com/FJRG2007/polaris/main/dashboard/packages/core/src/local-models/catalogue.json";
/** The largest catalog a client reads. */
export const LOCAL_MODEL_CATALOGUE_BYTES = 512 * 1024;

export const GPU_VENDORS = ["nvidia", "amd", "apple", "intel", "other"] as const;
export type GpuVendor = (typeof GPU_VENDORS)[number];

const bytes = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** What the runner found on its computer. Free disk is the volume models go to. */
export const localHardwareSchema = z.object({
    cpu: z.object({ model: z.string().max(120), cores: z.number().int().min(1).max(4096) }),
    ramBytes: bytes,
    gpus: z
        .array(
            z.object({
                vendor: z.enum(GPU_VENDORS),
                name: z.string().max(120),
                /** Dedicated memory; for `unified` the share of RAM the GPU may use is estimated here. */
                vramBytes: bytes,
                unified: z.boolean()
            })
        )
        .max(8),
    freeDiskBytes: bytes.optional()
});
export type LocalHardware = z.infer<typeof localHardwareSchema>;

/** An Ollama tag: `name:tag`, optionally `namespace/name:tag`. */
export const OLLAMA_TAG =
    /^[a-z0-9][a-z0-9._-]{0,79}(\/[a-z0-9][a-z0-9._-]{0,79})?:[a-z0-9][a-z0-9._-]{0,79}$/;
export const ollamaTagSchema = z.string().max(170).regex(OLLAMA_TAG);

/** A Hugging Face repository part, as the Hub allows it, never a `..`. */
const HF_REPO_PART = "[A-Za-z0-9](?:[A-Za-z0-9._-]{0,94}[A-Za-z0-9_-])?";
/** One quantization of a Hub GGUF repository, as Ollama pulls and lists it: `hf.co/<owner>/<name>:<quant>`. */
export const HF_REF = new RegExp(
    `^hf\\.co/${HF_REPO_PART}/${HF_REPO_PART}:[A-Za-z0-9][A-Za-z0-9._-]{0,40}$`
);
export const hfRefSchema = z
    .string()
    .max(240)
    .regex(HF_REF)
    .refine((ref) => !ref.includes(".."));
/** A model an Ollama runtime pulls: a registry tag or a Hub reference. */
export const pullableRefSchema = z.union([ollamaTagSchema, hfRefSchema]);

export const MODEL_USES = ["chat", "code", "reasoning", "vision"] as const;

export const modelVariantSchema = z.object({
    tag: ollamaTagSchema,
    /** As the registry names the file type: `Q4_K_M`, `Q8_0`, `MXFP4`... */
    quant: z
        .string()
        .max(20)
        .regex(/^[A-Za-z0-9_]+$/),
    /** Everything the pull downloads. */
    sizeBytes: bytes.min(1)
});
export type ModelVariant = z.infer<typeof modelVariantSchema>;

export const catalogueModelSchema = z.object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/),
    name: z.string().min(1).max(80),
    publisher: z.string().max(60),
    uses: z.array(z.enum(MODEL_USES)).max(MODEL_USES.length),
    tools: z.boolean(),
    thinking: z.boolean(),
    /** Parameters, in billions. */
    params: z.number().positive().max(10_000),
    /** For a mixture of experts: the parameters read per token, in billions. */
    activeParams: z.number().positive().max(10_000).optional(),
    variants: z.array(modelVariantSchema).min(1).max(12)
});
export type CatalogueModel = z.infer<typeof catalogueModelSchema>;

export const modelCatalogueSchema = z.object({
    version: z.literal(1),
    updated: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    runtime: z.literal("ollama"),
    models: z.array(catalogueModelSchema).max(500)
});
export type ModelCatalogue = z.infer<typeof modelCatalogueSchema>;

/** The catalog that ships with this build. Validated, so a bad edit fails a test. */
export const BUNDLED_MODEL_CATALOGUE: ModelCatalogue = modelCatalogueSchema.parse(seed);

/** A fetched catalog, or null when it is not one. Unknown models are skipped
 *  one by one rather than losing the whole list. Pure. */
export function readModelCatalogue(raw: unknown): ModelCatalogue | null {
    const head = z
        .object({
            version: z.literal(1),
            updated: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            runtime: z.literal("ollama"),
            models: z.array(z.unknown()).max(500)
        })
        .safeParse(raw);
    if (!head.success) return null;
    const models = head.data.models.flatMap((entry) => {
        const parsed = catalogueModelSchema.safeParse(entry);
        return parsed.success ? [parsed.data] : [];
    });
    return models.length > 0 ? { ...head.data, models } : null;
}

/** The context a fit is planned for when nobody chose one. */
export const PLANNED_CONTEXT_TOKENS = 8192;

const GIB = 1024 ** 3;
/** Runtime buffers and the compute graph, beside the weights and the cache. */
const OVERHEAD_BYTES = 0.5 * GIB;
/** KV cache bytes per token per billion parameters at f16: Llama 3 8B's
 *  32 layers x 8 KV heads x 128 x 2 x 2 bytes is 128 KiB a token. */
const KV_BYTES_PER_TOKEN_PER_B = 16 * 1024;
/** Effective bandwidth, GB/s, a little under the usual peak so the class is not optimistic. */
const BANDWIDTH = { gpu: 250, unified: 80, cpu: 25 } as const;
/** Share of RAM left to a model after the system and the apps already open. */
const RAM_SHARE = 0.7;
/** Share of a discrete card's memory a model may take. */
const VRAM_SHARE = 0.9;

export const MODEL_FITS = ["fits", "slow", "no"] as const;
export type ModelFit = (typeof MODEL_FITS)[number];
export const MODEL_SPEEDS = ["fast", "good", "slow", "crawl"] as const;
export type ModelSpeed = (typeof MODEL_SPEEDS)[number];

export interface FitEstimate {
    readonly fit: ModelFit;
    readonly speed: ModelSpeed;
    /** Where the layers go: all on the GPU, split, or all in RAM. */
    readonly placement: "gpu" | "split" | "cpu";
    /** Share of the model on the GPU, 0 to 1. */
    readonly gpuShare: number;
    readonly tokensPerSecond: number;
    readonly memoryBytes: number;
    /** Whether the download fits on the disk with room to spare (unknown disk: true). */
    readonly disk: boolean;
}

/** The memory one variant needs at `context` tokens. Pure. */
export function modelMemoryBytes(
    model: Pick<CatalogueModel, "params">,
    variant: ModelVariant,
    context = PLANNED_CONTEXT_TOKENS
): number {
    return Math.round(
        variant.sizeBytes + context * model.params * KV_BYTES_PER_TOKEN_PER_B + OVERHEAD_BYTES
    );
}

/** How much of the GPU a model may use, and how fast it reads. Intel and other
 *  GPUs are not offloaded to by the runtime, so they count as none. Pure. */
export function gpuBudget(hardware: LocalHardware): { bytes: number; bandwidth: number } {
    const usable = hardware.gpus.filter(
        (gpu) => gpu.vendor === "nvidia" || gpu.vendor === "amd" || gpu.vendor === "apple"
    );
    if (usable.length === 0) return { bytes: 0, bandwidth: 0 };
    const unified = usable.find((gpu) => gpu.unified);
    if (unified) {
        // Metal's working set is about two thirds of RAM, three quarters above 36 GiB.
        const share = hardware.ramBytes > 36 * GIB ? 0.75 : 0.66;
        return { bytes: Math.round(hardware.ramBytes * share), bandwidth: BANDWIDTH.unified };
    }
    // Layers split across cards: the runtime fills them together.
    return {
        bytes: Math.round(usable.reduce((sum, gpu) => sum + gpu.vramBytes, 0) * VRAM_SHARE),
        bandwidth: BANDWIDTH.gpu
    };
}

/** Whether and how fast one variant runs on this hardware. Pure. */
export function estimateFit(
    model: CatalogueModel,
    variant: ModelVariant,
    hardware: LocalHardware,
    context = PLANNED_CONTEXT_TOKENS
): FitEstimate {
    const memoryBytes = modelMemoryBytes(model, variant, context);
    const gpu = gpuBudget(hardware);
    const unified = hardware.gpus.some((entry) => entry.unified && entry.vendor === "apple");
    const ram = hardware.ramBytes * RAM_SHARE;
    const disk =
        hardware.freeDiskBytes === undefined ||
        hardware.freeDiskBytes >= variant.sizeBytes * 1.05 + GIB;
    // Bytes read per generated token: the active share of the weights.
    const perToken =
        variant.sizeBytes * Math.min(1, (model.activeParams ?? model.params) / model.params);
    let placement: FitEstimate["placement"];
    let gpuShare: number;
    if (gpu.bytes > 0 && memoryBytes <= gpu.bytes) {
        placement = "gpu";
        gpuShare = 1;
    } else if (gpu.bytes > 0 && !unified && memoryBytes - gpu.bytes <= ram) {
        placement = "split";
        gpuShare = gpu.bytes / memoryBytes;
    } else if (memoryBytes <= ram && !unified) {
        placement = "cpu";
        gpuShare = 0;
    } else {
        return {
            fit: "no",
            speed: "crawl",
            placement: "cpu",
            gpuShare: 0,
            tokensPerSecond: 0,
            memoryBytes,
            disk
        };
    }
    const seconds =
        (gpuShare * perToken) / (gpu.bandwidth * 1e9 || 1) +
        ((1 - gpuShare) * perToken) / (BANDWIDTH.cpu * 1e9);
    const tokensPerSecond = Math.round((1 / seconds) * 10) / 10;
    const speed: ModelSpeed =
        tokensPerSecond >= 25
            ? "fast"
            : tokensPerSecond >= 10
              ? "good"
              : tokensPerSecond >= 4
                ? "slow"
                : "crawl";
    const fit: ModelFit =
        speed === "fast" || speed === "good" ? "fits" : speed === "slow" ? "slow" : "no";
    return {
        fit,
        speed,
        placement,
        gpuShare: Math.round(gpuShare * 100) / 100,
        tokensPerSecond,
        memoryBytes,
        disk
    };
}

const RANK: Record<ModelFit, number> = { fits: 0, slow: 1, no: 2 };

/** The variant to install: the largest quantization that fits well, else the
 *  smallest that runs at all, else the smallest. Pure. */
export function bestVariant(
    model: CatalogueModel,
    hardware: LocalHardware,
    context = PLANNED_CONTEXT_TOKENS
): { variant: ModelVariant; estimate: FitEstimate } {
    const rated = [...model.variants]
        .sort((a, b) => a.sizeBytes - b.sizeBytes)
        .map((variant) => ({ variant, estimate: estimateFit(model, variant, hardware, context) }));
    const fits = rated.filter((entry) => entry.estimate.fit === "fits");
    if (fits.length > 0) return fits[fits.length - 1]!;
    return rated.find((entry) => entry.estimate.fit === "slow") ?? rated[0]!;
}

export interface ModelRecommendation {
    readonly model: CatalogueModel;
    readonly variant: ModelVariant;
    readonly estimate: FitEstimate;
}

/** Every model with its best variant, fits first, then larger models first
 *  (more capable for the same fit). Pure. */
export function recommendModels(
    catalogue: ModelCatalogue,
    hardware: LocalHardware,
    context = PLANNED_CONTEXT_TOKENS
): ModelRecommendation[] {
    return catalogue.models
        .map((model) => ({ model, ...bestVariant(model, hardware, context) }))
        .sort(
            (a, b) =>
                RANK[a.estimate.fit] - RANK[b.estimate.fit] ||
                b.model.params - a.model.params ||
                a.model.name.localeCompare(b.model.name)
        );
}

export * from "./params.js";
