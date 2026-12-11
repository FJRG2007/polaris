/**
 * Whether one quantization of a model fits a machine, at the context it will
 * be loaded with - LM Studio's "full GPU offload possible / partial / likely
 * too large" - and the load settings clamped to what that machine can hold.
 *
 * Memory is the weights, plus the KV cache for the context, plus a vision
 * projector when there is one, plus a fixed allowance for the runtime's
 * buffers. The KV cache is exact when the model's shape is known (Ollama's
 * `/api/show` reports layers, KV heads and the head size of an installed
 * model): 2 (K and V) x layers x KV heads x head size x context x bytes per
 * element. Before that - a model on the Hub not yet downloaded - it is the
 * per-parameter approximation the catalog's estimate uses
 * (`core.estimateFit`): 16 KiB a token per billion parameters at f16. The
 * placement and the speed class follow `core.estimateFit` exactly, with this
 * memory figure in place of its own, so a catalog model and a Hub model of the
 * same size read the same.
 *
 * Pure.
 */

import * as core from "@polaris/core";
import { MAX_CONTEXT, MIN_CONTEXT, type KvCacheType, type LoadParams } from "./params";

const GIB = 1024 ** 3;
/** Runtime buffers and the compute graph: `core`'s OVERHEAD_BYTES. */
export const OVERHEAD_BYTES = 0.5 * GIB;
/** KV bytes a token per billion parameters at f16: `core`'s KV_BYTES_PER_TOKEN_PER_B. */
export const KV_BYTES_PER_TOKEN_PER_B = 16 * 1024;
/** Bytes an element of the KV cache takes, per type (q8_0 and q4_0 carry a scale per 32). */
export const KV_ELEMENT_BYTES: Record<KvCacheType, number> = { f16: 2, q8_0: 34 / 32, q4_0: 18 / 32 };
const BANDWIDTH = { gpu: 250, cpu: 25 } as const;
const RAM_SHARE = 0.7;
/** Share of a discrete card's memory a model may take: `core`'s VRAM_SHARE. */
const VRAM_SHARE = 0.9;

/** The engine a load runs on, which decides which of a server's cards it is handed. */
export type FitEngine = "ollama" | "llamacpp";

/**
 * The cards each engine on a model server is handed. Ollama's container gets
 * NVIDIA's (`gpus: all`) and nothing else - its image has no ROCm or Vulkan
 * build - while llama.cpp's Vulkan and ROCm builds are handed AMD and Intel
 * cards too (`llama-args.ts`). Apple's is the Mac's own, read where the
 * runtime runs on one.
 */
const ENGINE_VENDORS: Record<FitEngine, readonly core.GpuVendor[]> = {
    ollama: ["nvidia", "apple"],
    llamacpp: ["nvidia", "amd", "intel", "apple"]
};

/** The machine as one engine sees it: only the cards it is handed. Pure. */
export function engineHardware(hardware: core.LocalHardware, engine: FitEngine): core.LocalHardware {
    return { ...hardware, gpus: hardware.gpus.filter((gpu) => ENGINE_VENDORS[engine].includes(gpu.vendor)) };
}

/**
 * How much of the cards one engine may fill, and how fast it reads them:
 * `core.gpuBudget` for the cards that engine is handed. Unlike it, an Intel
 * card counts for llama.cpp, which offloads to it. A card the processor
 * carries (an Intel iGPU, an AMD APU) counts as none: it reads the same RAM
 * at the same speed, so the honest estimate is the processor's, while
 * llama.cpp still gets the card for the prompt. Pure.
 */
export function gpuBudgetFor(hardware: core.LocalHardware, engine: FitEngine = "ollama"): { bytes: number; bandwidth: number } {
    const cards = engineHardware(hardware, engine).gpus;
    if (cards.some((gpu) => gpu.vendor === "apple")) return core.gpuBudget({ ...hardware, gpus: cards });
    const discrete = cards.filter((gpu) => !gpu.unified && gpu.vramBytes > 0);
    if (discrete.length === 0) return { bytes: 0, bandwidth: 0 };
    // Layers split across cards: the runtime fills them together.
    return { bytes: Math.round(discrete.reduce((sum, gpu) => sum + gpu.vramBytes, 0) * VRAM_SHARE), bandwidth: BANDWIDTH.gpu };
}

/** A model's shape, when it is known. */
export interface ModelShape {
    readonly layers: number;
    readonly kvHeads: number;
    readonly headDim: number;
}

export interface FitInput {
    /** The weights file(s). */
    readonly weightsBytes: number;
    /** Parameters, in billions; null when unknown (then the weights stand in at ~4.5 bits). */
    readonly paramsB: number | null;
    /** For a mixture of experts: the parameters read per token, in billions. */
    readonly activeParamsB?: number | null;
    readonly projectorBytes?: number;
    readonly shape?: ModelShape | null;
    readonly context: number;
    readonly kvCacheType?: KvCacheType;
}

/** Parameters, in billions, taken as known: the given figure or one read off the size. Pure. */
export function paramsFor(input: Pick<FitInput, "paramsB" | "weightsBytes">): number {
    if (input.paramsB && input.paramsB > 0) return input.paramsB;
    // About 4.5 bits a weight, the common Q4_K_M.
    return Math.max(0.01, (input.weightsBytes * 8) / 4.5 / 1e9);
}

/** The KV cache's bytes at `context` tokens. Pure. */
export function kvCacheBytes(input: Pick<FitInput, "paramsB" | "weightsBytes" | "shape" | "kvCacheType">, context: number): number {
    const element = KV_ELEMENT_BYTES[input.kvCacheType ?? "f16"];
    const shape = input.shape;
    if (shape && shape.layers > 0 && shape.kvHeads > 0 && shape.headDim > 0) {
        return Math.round(2 * shape.layers * shape.kvHeads * shape.headDim * context * element);
    }
    return Math.round(context * paramsFor(input) * KV_BYTES_PER_TOKEN_PER_B * (element / 2));
}

/** Everything one load needs in memory. Pure. */
export function memoryNeeded(input: FitInput): { weights: number; kv: number; projector: number; overhead: number; total: number } {
    const kv = kvCacheBytes(input, input.context);
    const projector = input.projectorBytes ?? 0;
    const weights = input.weightsBytes;
    return { weights, kv, projector, overhead: OVERHEAD_BYTES, total: weights + kv + projector + OVERHEAD_BYTES };
}

/** Whether and how fast this load runs on this hardware: `core.FitEstimate`'s shape. Pure. */
export function estimateLoad(input: FitInput, hardware: core.LocalHardware, engine: FitEngine = "ollama"): core.FitEstimate {
    const memoryBytes = memoryNeeded(input).total;
    const gpu = gpuBudgetFor(hardware, engine);
    const unified = hardware.gpus.some((entry) => entry.unified && entry.vendor === "apple");
    const ram = hardware.ramBytes * RAM_SHARE;
    const disk = hardware.freeDiskBytes === undefined || hardware.freeDiskBytes >= (input.weightsBytes + (input.projectorBytes ?? 0)) * 1.05 + GIB;
    const params = paramsFor(input);
    const active = input.activeParamsB && input.activeParamsB > 0 ? input.activeParamsB : params;
    const perToken = input.weightsBytes * Math.min(1, active / params);
    let placement: core.FitEstimate["placement"];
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
        return { fit: "no", speed: "crawl", placement: "cpu", gpuShare: 0, tokensPerSecond: 0, memoryBytes, disk };
    }
    const seconds = (gpuShare * perToken) / (gpu.bandwidth * 1e9 || 1) + ((1 - gpuShare) * perToken) / (BANDWIDTH.cpu * 1e9);
    const tokensPerSecond = Math.round((1 / seconds) * 10) / 10;
    const speed: core.ModelSpeed = tokensPerSecond >= 25 ? "fast" : tokensPerSecond >= 10 ? "good" : tokensPerSecond >= 4 ? "slow" : "crawl";
    const fit: core.ModelFit = speed === "fast" || speed === "good" ? "fits" : speed === "slow" ? "slow" : "no";
    return { fit, speed, placement, gpuShare: Math.round(gpuShare * 100) / 100, tokensPerSecond, memoryBytes, disk };
}

/** The most memory a load may take on this machine: the GPU's budget, or RAM's share beside it. Pure. */
export function memoryCeiling(hardware: core.LocalHardware, engine: FitEngine = "ollama"): number {
    const gpu = gpuBudgetFor(hardware, engine);
    const unified = hardware.gpus.some((entry) => entry.unified && entry.vendor === "apple");
    if (unified) return gpu.bytes;
    return gpu.bytes + hardware.ramBytes * RAM_SHARE;
}

/** The longest context that still fits, rounded down to a multiple of 256, or 0 when not even the shortest does. Pure. */
export function maxContextThatFits(input: Omit<FitInput, "context">, hardware: core.LocalHardware, engine: FitEngine = "ollama"): number {
    const room = memoryCeiling(hardware, engine) - input.weightsBytes - (input.projectorBytes ?? 0) - OVERHEAD_BYTES;
    const perToken = kvCacheBytes(input, 1);
    if (room <= 0 || perToken <= 0) return 0;
    const tokens = Math.floor(room / perToken / 256) * 256;
    return tokens >= MIN_CONTEXT ? Math.min(tokens, MAX_CONTEXT) : 0;
}

export interface ClampFacts {
    readonly hardware: core.LocalHardware | null;
    /** The context the model was trained for. */
    readonly trainedContext: number | null;
    readonly layers: number | null;
    /** What the context is clamped to so it fits, when the size is known. */
    readonly fit: Omit<FitInput, "context"> | null;
    /** The engine it loads on; Ollama when not said. */
    readonly engine?: FitEngine;
}

export type ClampNote = "context-trained" | "context-memory" | "layers" | "threads" | "no-gpu";

/**
 * Load settings brought inside what the model and the machine allow: the
 * context to what the model was trained for and what fits in memory, the GPU
 * layers to the model's layers (none without a GPU), the threads to the
 * cores. Each change is noted, so the screen says what it did. Pure.
 */
export function clampLoadParams(params: LoadParams, facts: ClampFacts): { params: LoadParams; notes: ClampNote[] } {
    const out: LoadParams = { ...params };
    const notes: ClampNote[] = [];
    if (out.contextLength !== undefined) {
        if (facts.trainedContext && out.contextLength > facts.trainedContext) {
            out.contextLength = Math.max(MIN_CONTEXT, facts.trainedContext);
            notes.push("context-trained");
        }
        if (facts.hardware && facts.fit) {
            const most = maxContextThatFits(facts.fit, facts.hardware, facts.engine);
            if (most > 0 && out.contextLength > most) {
                out.contextLength = most;
                notes.push("context-memory");
            }
        }
    }
    if (out.gpuLayers !== undefined && out.gpuLayers > 0) {
        // No card this engine is handed at all; one the processor carries still takes layers.
        const engine = facts.engine ?? "ollama";
        if (facts.hardware && gpuBudgetFor(facts.hardware, engine).bytes === 0 && !engineHardware(facts.hardware, engine).gpus.some((gpu) => gpu.unified)) {
            out.gpuLayers = 0;
            notes.push("no-gpu");
        } else if (facts.layers && out.gpuLayers > facts.layers + 1) {
            // One past the blocks is the output layer, which llama.cpp counts too.
            out.gpuLayers = facts.layers + 1;
            notes.push("layers");
        }
    }
    const cores = facts.hardware?.cpu.cores ?? 0;
    // A server's cores are not sampled (`serverHardware` says 1): no clamp then.
    if (out.threads !== undefined && cores > 1 && out.threads > cores) {
        out.threads = cores;
        notes.push("threads");
    }
    return { params: out, notes };
}

/** The model's shape from Ollama's `/api/show` `model_info`, when it reports it. Pure. */
export function shapeFromModelInfo(info: unknown): { shape: ModelShape | null; layers: number | null; trainedContext: number | null; paramsB: number | null } {
    if (typeof info !== "object" || info === null) return { shape: null, layers: null, trainedContext: null, paramsB: null };
    const entries = info as Record<string, unknown>;
    const arch = typeof entries["general.architecture"] === "string" ? (entries["general.architecture"] as string) : null;
    const num = (key: string): number | null => {
        const value = arch ? entries[`${arch}.${key}`] : undefined;
        // Some models give one KV-head count per layer: the largest is the cache's worst case.
        if (Array.isArray(value)) {
            const numbers = value.filter((entry): entry is number => typeof entry === "number" && Number.isFinite(entry));
            return numbers.length ? Math.max(...numbers) : null;
        }
        return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
    };
    const layers = num("block_count");
    const heads = num("attention.head_count");
    const kvHeads = num("attention.head_count_kv") ?? heads;
    const embedding = num("embedding_length");
    const headDim = num("attention.key_length") ?? (embedding && heads ? embedding / heads : null);
    const count = entries["general.parameter_count"];
    return {
        shape: layers && kvHeads && headDim ? { layers, kvHeads, headDim } : null,
        layers,
        trainedContext: num("context_length"),
        paramsB: typeof count === "number" && count > 0 ? Math.round((count / 1e9) * 100) / 100 : null
    };
}

/** Each quantization of a Hub repository rated for one machine at one context. Pure. */
export function quantFits(
    repo: Pick<import("./hf").HfRepo, "quants" | "paramsB" | "projector" | "contextLength">,
    hardware: core.LocalHardware | null,
    context: number,
    kvCacheType: KvCacheType = "f16",
    engine: FitEngine = "ollama"
): { quant: string; estimate: core.FitEstimate | null; maxContext: number | null }[] {
    const planned = Math.max(MIN_CONTEXT, Math.min(context, repo.contextLength ?? MAX_CONTEXT));
    return repo.quants.map((quant) => {
        const input = { weightsBytes: quant.sizeBytes, paramsB: repo.paramsB, projectorBytes: repo.projector?.sizeBytes ?? 0, kvCacheType };
        if (!hardware || quant.sizeBytes === 0) return { quant: quant.quant, estimate: null, maxContext: null };
        const most = maxContextThatFits(input, hardware, engine);
        return {
            quant: quant.quant,
            estimate: estimateLoad({ ...input, context: planned }, hardware, engine),
            maxContext: most > 0 ? Math.min(most, repo.contextLength ?? most) : 0
        };
    });
}

/** What the settings screen needs of a model to say how much of it fits: its size and shape. */
export interface FitFacts {
    readonly weightsBytes: number;
    readonly paramsB: number | null;
    readonly shape: ModelShape | null;
    /** The repeating blocks, `block_count`. */
    readonly layers: number | null;
}

export interface LayerFit {
    /** The context the figure is for. */
    readonly context: number;
    /** The model's layers, and how many of them fit on the cards at that context. */
    readonly layers: number;
    readonly fitting: number;
    /** A shorter context at which every layer fits, when there is one and it is shorter. */
    readonly suggestedContext: number | null;
    /** The layer count to set, when the one set is not what fits. */
    readonly suggestedLayers: number | null;
}

/**
 * How many of a model's layers fit on the cards one engine is handed, at a
 * context, for the line under its load settings: the cards' budget less the
 * runtime's allowance and the projector, split into layers of equal weight and
 * cache. With it, a shorter context that would put every layer on the cards,
 * and the layer count to set when an explicit one is not what fits (`gpuLayers`
 * -1 or unset leaves it to the engine, which needs no suggestion). Null with no
 * card or no known layer count. An estimate: llama.cpp's `--fit` measures the
 * real free memory when it loads. Pure.
 */
export function layerFit(
    facts: FitFacts,
    hardware: core.LocalHardware,
    engine: FitEngine,
    load: { readonly context: number; readonly kvCacheType?: KvCacheType; readonly gpuLayers?: number; readonly trainedContext?: number | null }
): LayerFit | null {
    const layers = facts.shape?.layers ?? facts.layers;
    const budget = gpuBudgetFor(hardware, engine).bytes;
    if (!layers || layers <= 0 || budget <= 0 || facts.weightsBytes <= 0) return null;
    const input = { weightsBytes: facts.weightsBytes, paramsB: facts.paramsB, shape: facts.shape, kvCacheType: load.kvCacheType };
    const context = Math.max(MIN_CONTEXT, Math.min(MAX_CONTEXT, Math.trunc(load.context)));
    const perLayer = (facts.weightsBytes + kvCacheBytes(input, context)) / layers;
    const fitting = Math.max(0, Math.min(layers, Math.floor((budget - OVERHEAD_BYTES) / perLayer)));
    let suggestedContext: number | null = null;
    if (fitting < layers) {
        // Every layer on the cards: what is left after the weights, as whole KiB-tokens of cache.
        const room = budget - OVERHEAD_BYTES - facts.weightsBytes;
        const perToken = kvCacheBytes(input, 1);
        const tokens = room > 0 && perToken > 0 ? Math.floor(room / perToken / 1024) * 1024 : 0;
        const most = Math.min(tokens, load.trainedContext ?? MAX_CONTEXT, MAX_CONTEXT);
        if (most >= 1024 && most < context) suggestedContext = most;
    }
    const set = load.gpuLayers;
    const suggestedLayers = set !== undefined && set >= 0 && Math.min(set, layers) !== fitting ? fitting : null;
    return { context, layers, fitting, suggestedContext, suggestedLayers };
}

/** A context as people say it: `16K` for 16384, the number itself otherwise. Pure. */
export function contextLabel(tokens: number): string {
    return tokens >= 1024 && tokens % 1024 === 0 ? `${tokens / 1024}K` : String(tokens);
}
