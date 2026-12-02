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

describe("vLLM and SGLang", () => {
    const nvidiaCards = (vramGiB: number, cards: number): core.LocalHardware => ({
        cpu: { model: "", cores: 16 },
        ramBytes: 128 * GIB,
        gpus: Array.from({ length: cards }, () => ({ vendor: "nvidia" as const, name: "GPU", vramBytes: vramGiB * GIB, unified: false })),
        freeDiskBytes: 500 * GIB
    });

    it("never place part of a model on the processor", () => {
        const load = { weightsBytes: 20 * GIB, paramsB: 10, context: 8192 };
        expect(fit.estimateLoad(load, nvidiaCards(16, 1), "llamacpp").placement).not.toBe("gpu");
        expect(fit.estimateLoad(load, nvidiaCards(16, 1), "vllm").fit).toBe("no");
        expect(fit.estimateLoad(load, nvidiaCards(32, 1), "vllm")).toMatchObject({ placement: "gpu" });
    });

    it("run faster split across cards", () => {
        const load = { weightsBytes: 10 * GIB, paramsB: 10, context: 8192 };
        const one = fit.estimateLoad(load, nvidiaCards(24, 1), "vllm");
        const two = fit.estimateLoad(load, nvidiaCards(24, 2), "vllm");
        expect(two.tokensPerSecond).toBeGreaterThan(one.tokensPerSecond);
    });

    it("run on NVIDIA cards only", () => {
        const amd: core.LocalHardware = { ...nvidiaCards(24, 1), gpus: [{ vendor: "amd", name: "GPU", vramBytes: 24 * GIB, unified: false }] };
        const load = { weightsBytes: 4 * GIB, paramsB: 7, context: 8192 };
        expect(fit.estimateLoad(load, amd, "vllm").fit).toBe("no");
        expect(fit.estimateLoad(load, amd, "sglang").fit).toBe("no");
        expect(fit.estimateLoad(load, amd, "llamacpp").placement).toBe("gpu");
    });
});
