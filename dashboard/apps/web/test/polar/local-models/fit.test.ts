/**
 * The fit of one load on one machine: the weights, the KV cache for the
 * context (exact from the model's shape, else the per-parameter estimate the
 * catalog uses), a projector and the runtime's allowance; where it goes; the
 * longest context that fits; and load settings clamped to the model and the
 * machine.
 */

import { describe, expect, it } from "vitest";
import * as core from "@polaris/core";
import * as fit from "@/lib/polar/local-models/fit";

const GIB = 1024 ** 3;

const machine = (ramGiB: number, vramGiB: number, unified = false): core.LocalHardware => ({
    cpu: { model: "", cores: 16 },
    ramBytes: ramGiB * GIB,
    gpus: vramGiB > 0 || unified ? [{ vendor: unified ? "apple" : "nvidia", name: "GPU", vramBytes: vramGiB * GIB, unified }] : [],
    freeDiskBytes: 500 * GIB
});

// Llama 3 8B: 32 layers, 8 KV heads, 128 a head.
const LLAMA_SHAPE = { layers: 32, kvHeads: 8, headDim: 128 };

describe("the KV cache", () => {
    it("is exact from the model's shape: 2 x layers x KV heads x head size x bytes, per token", () => {
        expect(fit.kvCacheBytes({ weightsBytes: 0, paramsB: 8, shape: LLAMA_SHAPE }, 1)).toBe(2 * 32 * 8 * 128 * 2);
        expect(fit.kvCacheBytes({ weightsBytes: 0, paramsB: 8, shape: LLAMA_SHAPE }, 8192)).toBe(128 * 1024 * 8192);
    });

    it("shrinks with a quantized cache", () => {
        const f16 = fit.kvCacheBytes({ weightsBytes: 0, paramsB: 8, shape: LLAMA_SHAPE, kvCacheType: "f16" }, 8192);
        const q8 = fit.kvCacheBytes({ weightsBytes: 0, paramsB: 8, shape: LLAMA_SHAPE, kvCacheType: "q8_0" }, 8192);
        const q4 = fit.kvCacheBytes({ weightsBytes: 0, paramsB: 8, shape: LLAMA_SHAPE, kvCacheType: "q4_0" }, 8192);
        expect(q8 / f16).toBeCloseTo(34 / 64, 5);
        expect(q4 / f16).toBeCloseTo(18 / 64, 5);
    });

    it("falls back to the catalog's 16 KiB a token per billion parameters, which matches core's own estimate", () => {
        const model: core.CatalogueModel = { id: "m", name: "M", publisher: "", uses: [], tools: false, thinking: false, params: 8, variants: [{ tag: "m:8b", quant: "Q4_K_M", sizeBytes: 4.9e9 }] };
        const ours = fit.memoryNeeded({ weightsBytes: 4.9e9, paramsB: 8, context: 8192 }).total;
        expect(ours).toBe(core.modelMemoryBytes(model, model.variants[0]!, 8192));
    });

    it("reads parameters off the weights when nobody counted them", () => {
        expect(fit.paramsFor({ paramsB: null, weightsBytes: 4.5e9 })).toBeCloseTo(8, 5);
    });
});

describe("estimateLoad", () => {
    const model = { weightsBytes: 4.9e9, paramsB: 8, shape: LLAMA_SHAPE };

    it("puts a model that fits on the GPU there, and counts the projector", () => {
        const estimate = fit.estimateLoad({ ...model, context: 8192 }, machine(32, 24));
        expect(estimate.placement).toBe("gpu");
        expect(estimate.fit).toBe("fits");
        const withProjector = fit.estimateLoad({ ...model, context: 8192, projectorBytes: GIB }, machine(32, 24));
        expect(withProjector.memoryBytes - estimate.memoryBytes).toBe(GIB);
    });

    it("splits one that does not, and runs it on the CPU without a GPU", () => {
        expect(fit.estimateLoad({ ...model, context: 8192 }, machine(64, 4)).placement).toBe("split");
        const cpu = fit.estimateLoad({ ...model, context: 8192 }, machine(64, 0));
        expect(cpu.placement).toBe("cpu");
        expect(cpu.gpuShare).toBe(0);
    });

    it("says too large when memory cannot hold it, and a longer context costs more", () => {
        const none = fit.estimateLoad({ weightsBytes: 40 * GIB, paramsB: 70, context: 8192 }, machine(16, 0));
        expect(none).toMatchObject({ fit: "no", tokensPerSecond: 0 });
        const short = fit.estimateLoad({ ...model, context: 4096 }, machine(32, 24)).memoryBytes;
        const long = fit.estimateLoad({ ...model, context: 65_536 }, machine(32, 24)).memoryBytes;
        expect(long).toBeGreaterThan(short);
    });

    it("reads a mixture of experts' speed from its active parameters", () => {
        const dense = fit.estimateLoad({ weightsBytes: 17 * GIB, paramsB: 30, context: 8192 }, machine(64, 0));
        const moe = fit.estimateLoad({ weightsBytes: 17 * GIB, paramsB: 30, activeParamsB: 3, context: 8192 }, machine(64, 0));
        expect(moe.tokensPerSecond).toBeGreaterThan(dense.tokensPerSecond * 5);
    });
});

describe("maxContextThatFits", () => {
    it("is what is left after the weights, over the cache per token, in steps of 256", () => {
        const hardware = machine(16, 24);
        const most = fit.maxContextThatFits({ weightsBytes: 4.9e9, paramsB: 8, shape: LLAMA_SHAPE }, hardware);
        expect(most % 256).toBe(0);
        const ceiling = fit.memoryCeiling(hardware);
        const used = fit.memoryNeeded({ weightsBytes: 4.9e9, paramsB: 8, shape: LLAMA_SHAPE, context: most }).total;
        expect(used).toBeLessThanOrEqual(ceiling);
        expect(fit.memoryNeeded({ weightsBytes: 4.9e9, paramsB: 8, shape: LLAMA_SHAPE, context: most + 256 }).total).toBeGreaterThan(ceiling);
    });

    it("is 0 when the weights alone do not fit", () => {
        expect(fit.maxContextThatFits({ weightsBytes: 100 * GIB, paramsB: 120 }, machine(16, 0))).toBe(0);
    });
});

describe("clampLoadParams", () => {
    const facts = { hardware: machine(16, 8), trainedContext: 32_768, layers: 32, fit: { weightsBytes: 4.9e9, paramsB: 8, shape: LLAMA_SHAPE } };

    it("cuts the context to what the model was trained for, then to what fits", () => {
        expect(fit.clampLoadParams({ contextLength: 131_072 }, { ...facts, fit: null })).toEqual({ params: { contextLength: 32_768 }, notes: ["context-trained"] });
        const tight = fit.clampLoadParams({ contextLength: 32_768 }, { ...facts, hardware: machine(8, 0) });
        expect(tight.notes).toContain("context-memory");
        expect(tight.params.contextLength!).toBeLessThan(32_768);
    });

    it("cuts GPU layers to the model's, and to none without a GPU", () => {
        expect(fit.clampLoadParams({ gpuLayers: 200 }, facts)).toEqual({ params: { gpuLayers: 33 }, notes: ["layers"] });
        expect(fit.clampLoadParams({ gpuLayers: 20 }, { ...facts, hardware: machine(16, 0) })).toEqual({ params: { gpuLayers: 0 }, notes: ["no-gpu"] });
        expect(fit.clampLoadParams({ gpuLayers: -1 }, facts).params.gpuLayers).toBe(-1);
    });

    it("cuts threads to the cores, but not on a server whose cores are not sampled", () => {
        expect(fit.clampLoadParams({ threads: 64 }, facts)).toEqual({ params: { threads: 16 }, notes: ["threads"] });
        const unsampled = { ...facts, hardware: { ...machine(16, 8), cpu: { model: "", cores: 1 } } };
        expect(fit.clampLoadParams({ threads: 64 }, unsampled).params.threads).toBe(64);
    });

    it("leaves what already fits alone", () => {
        expect(fit.clampLoadParams({ contextLength: 8192, gpuLayers: 20, threads: 8 }, facts)).toEqual({ params: { contextLength: 8192, gpuLayers: 20, threads: 8 }, notes: [] });
    });
});

describe("the model's shape from Ollama", () => {
    it("reads layers, KV heads and the head size, the trained context and the parameters", () => {
        const read = fit.shapeFromModelInfo({
            "general.architecture": "llama",
            "general.parameter_count": 8_030_261_248,
            "llama.block_count": 32,
            "llama.attention.head_count": 32,
            "llama.attention.head_count_kv": 8,
            "llama.embedding_length": 4096,
            "llama.context_length": 131072
        });
        expect(read).toEqual({ shape: LLAMA_SHAPE, layers: 32, trainedContext: 131072, paramsB: 8.03 });
    });

    it("takes the largest of per-layer KV head counts, and nothing from an unreadable answer", () => {
        const read = fit.shapeFromModelInfo({ "general.architecture": "g", "g.block_count": 4, "g.attention.head_count": 8, "g.attention.head_count_kv": [2, 4, "x"], "g.attention.key_length": 64 });
        expect(read.shape).toEqual({ layers: 4, kvHeads: 4, headDim: 64 });
        expect(fit.shapeFromModelInfo(null)).toEqual({ shape: null, layers: null, trainedContext: null, paramsB: null });
    });
});

describe("quantFits", () => {
    it("rates every quantization at the planned context, never past the trained one", () => {
        const repo = {
            paramsB: 8,
            projector: null,
            contextLength: 4096,
            quants: [
                { quant: "Q4_K_M", bits: 4.6, files: [], sizeBytes: 4.9e9, sharded: false, blocked: null },
                { quant: "F16", bits: 16, files: [], sizeBytes: 16e9, sharded: false, blocked: null }
            ]
        };
        const rated = fit.quantFits(repo, machine(16, 8), 65_536);
        expect(rated[0]!.estimate!.placement).toBe("gpu");
        expect(rated[1]!.estimate!.fit).not.toBe("fits");
        expect(rated[0]!.maxContext).toBeLessThanOrEqual(4096);
        expect(fit.quantFits(repo, null, 8192).every((entry) => entry.estimate === null)).toBe(true);
    });
});

describe("layerFit", () => {
    // Llama 3 8B at Q4: 4.9 GB over 32 layers.
    const facts: fit.FitFacts = { weightsBytes: 4.9e9, paramsB: 8, shape: LLAMA_SHAPE, layers: 32 };

    it("puts every layer on a card with room for the weights and the cache", () => {
        const result = fit.layerFit(facts, machine(32, 24), "llamacpp", { context: 8192 });
        expect(result).toMatchObject({ context: 8192, layers: 32, fitting: 32, suggestedContext: null, suggestedLayers: null });
    });

    it("counts the layers that fit on a small card, and offers the context at which they all do", () => {
        // 6 GiB card: 5.4 GiB of budget, 0.5 of it the runtime's.
        const result = fit.layerFit(facts, machine(32, 6), "llamacpp", { context: 32_768 })!;
        const perLayer = (4.9e9 + 128 * 1024 * 32_768) / 32;
        expect(result.fitting).toBe(Math.floor((6 * GIB * 0.9 - fit.OVERHEAD_BYTES) / perLayer));
        expect(result.fitting).toBeGreaterThan(0);
        expect(result.fitting).toBeLessThan(32);
        // What is left after the weights, in whole 1024-token steps of 128 KiB.
        const room = 6 * GIB * 0.9 - fit.OVERHEAD_BYTES - 4.9e9;
        expect(result.suggestedContext).toBe(Math.floor(room / (128 * 1024) / 1024) * 1024);
        // And at that context every layer does fit.
        expect(fit.layerFit(facts, machine(32, 6), "llamacpp", { context: result.suggestedContext! })!.fitting).toBe(32);
    });

    it("never suggests more context than the model was trained for, nor one under 1K", () => {
        expect(fit.layerFit(facts, machine(32, 8), "llamacpp", { context: 32_768 })!.suggestedContext).toBeGreaterThan(4096);
        expect(fit.layerFit(facts, machine(32, 8), "llamacpp", { context: 32_768, trainedContext: 4096 })!.suggestedContext).toBe(4096);
        // The weights alone overflow a 4 GiB card: no context puts them all there.
        expect(fit.layerFit(facts, machine(32, 4), "llamacpp", { context: 8192 })!.suggestedContext).toBeNull();
    });

    it("suggests the layer count only when an explicit one is not what fits", () => {
        const small = machine(32, 6);
        const fitting = fit.layerFit(facts, small, "llamacpp", { context: 32_768 })!.fitting;
        expect(fit.layerFit(facts, small, "llamacpp", { context: 32_768, gpuLayers: 99 })!.suggestedLayers).toBe(fitting);
        expect(fit.layerFit(facts, small, "llamacpp", { context: 32_768, gpuLayers: fitting })!.suggestedLayers).toBeNull();
        // -1 and unset leave it to the engine.
        expect(fit.layerFit(facts, small, "llamacpp", { context: 32_768, gpuLayers: -1 })!.suggestedLayers).toBeNull();
        expect(fit.layerFit(facts, small, "llamacpp", { context: 32_768 })!.suggestedLayers).toBeNull();
        // "All of them" written as more than the model has is all of them.
        expect(fit.layerFit(facts, machine(32, 24), "llamacpp", { context: 8192, gpuLayers: 99 })!.suggestedLayers).toBeNull();
    });

    it("updates with the context and the cache type", () => {
        const small = machine(32, 6);
        const long = fit.layerFit(facts, small, "llamacpp", { context: 65_536 })!.fitting;
        const short = fit.layerFit(facts, small, "llamacpp", { context: 16_384 })!.fitting;
        const quantized = fit.layerFit(facts, small, "llamacpp", { context: 65_536, kvCacheType: "q4_0" })!.fitting;
        expect(short).toBeGreaterThan(long);
        expect(quantized).toBeGreaterThan(long);
    });

    it("says nothing with no card the engine is handed, or no layer count", () => {
        expect(fit.layerFit(facts, machine(32, 0), "llamacpp", { context: 8192 })).toBeNull();
        expect(fit.layerFit({ ...facts, shape: null, layers: null }, machine(32, 24), "llamacpp", { context: 8192 })).toBeNull();
        const amd: core.LocalHardware = { ...machine(32, 0), gpus: [{ vendor: "amd", name: "GPU", vramBytes: 16 * GIB, unified: false }] };
        // Ollama's container is not handed an AMD card; llama.cpp's is.
        expect(fit.layerFit(facts, amd, "ollama", { context: 8192 })).toBeNull();
        expect(fit.layerFit(facts, amd, "llamacpp", { context: 8192 })!.fitting).toBe(32);
    });

    it("falls back to block_count when the full shape is unknown", () => {
        expect(fit.layerFit({ ...facts, shape: null, layers: 32 }, machine(32, 24), "llamacpp", { context: 8192 })!.layers).toBe(32);
    });
});

describe("contextLabel", () => {
    it("says whole thousands of tokens as K, anything else as the number", () => {
        expect(fit.contextLabel(16_384)).toBe("16K");
        expect(fit.contextLabel(131_072)).toBe("128K");
        expect(fit.contextLabel(1000)).toBe("1000");
        expect(fit.contextLabel(512)).toBe("512");
    });
});
