/**
 * The CanIRun.ai port grades a machine the way their site does. The expected
 * figures are what canirun.ai/api/compatibility answered on 2026-12-02 for an
 * RTX 4090 (24 GB) with 64 GB of RAM, at the quantization it recommended.
 */

import { describe, expect, it } from "vitest";
import * as canirun from "@/lib/polar/local-models/canirun/evaluate";
import { machineVerdicts } from "@/lib/polar/local-models/canirun/verdicts";
import { chooseRuntime, hardwareClass } from "@/lib/polar/local-models/canirun/runtimes";

const GIB = 1024 ** 3;
const rtx4090 = { ramBytes: 64 * GIB, gpus: [{ vendor: "nvidia" as const, name: "NVIDIA GeForce RTX 4090", vramBytes: 24 * GIB, unified: false }] };

function graded(id: string, quant: string, hardware = rtx4090) {
    const model = canirun.canIRunModels().find((entry) => entry.id === id)!;
    const size = model.quants.find((entry) => entry.name === quant)!;
    return canirun.evaluateQuant(model, size, canirun.canIRunHardware(hardware));
}

describe("CanIRun.ai grading", () => {
    it("reads the card from their table", () => {
        const hw = canirun.canIRunHardware(rtx4090);
        expect(hw.memoryBandwidth).toBe(1008);
        expect(hw.estimatedVRAM).toBe(24);
        expect(hw.systemRAM).toBe(64);
    });

    it("matches their answer for a mixture-of-experts model", () => {
        expect(graded("qwen3-30b-a3b", "Q5_K_M")).toMatchObject({ status: "can-run", grade: "A", score: 71, toksPerSec: 326 });
    });

    it("matches their answer for a dense model at F16", () => {
        expect(graded("llama3.1-8b", "F16")).toMatchObject({ status: "can-run", grade: "B", score: 62, toksPerSec: 42 });
    });

    it("matches their answer for an image model that spills to system RAM, with no tokens per second", () => {
        expect(graded("flux2-dev", "Q3_K_M")).toMatchObject({ status: "can-run-slow", grade: "D", score: 13, toksPerSec: null });
    });

    it("grades an Apple chip as one unified pool", () => {
        const mac = { ramBytes: 32 * GIB, gpus: [{ vendor: "apple" as const, name: "Apple M2 Max", vramBytes: 24 * GIB, unified: true }] };
        const hw = canirun.canIRunHardware(mac);
        expect(hw).toMatchObject({ isAppleSilicon: true, totalUsableRAM: 32, memoryBandwidth: 400 });
        expect(canirun.evaluateModel(16, hw)).toBe("can-run");
        expect(canirun.evaluateModel(20, hw)).toBe("tight");
        expect(canirun.evaluateModel(30, hw)).toBe("cannot-run");
    });

    it("runs from system RAM at 50 GB/s without a graphics card", () => {
        const hw = canirun.canIRunHardware({ ramBytes: 16 * GIB, gpus: [] });
        expect(hw).toMatchObject({ estimatedVRAM: null, totalUsableRAM: 16, memoryBandwidth: 50 });
    });

    it("grades nothing on a machine that has not reported itself", () => {
        const verdicts = machineVerdicts(null, ["ollama"]);
        expect(verdicts.hardware).toBeNull();
        expect(verdicts.models.length).toBeGreaterThan(100);
        expect(verdicts.models.every((model) => model.best.grade === "?")).toBe(true);
    });

    it("sorts the best fits first and grades every size", () => {
        const verdicts = machineVerdicts(rtx4090, ["llamacpp", "ollama"]);
        const first = verdicts.models[0]!;
        expect(first.best.grade).toBe("S");
        expect(verdicts.models.every((model) => model.quants.length > 0 && model.quants.every((quant) => quant.grade !== "?"))).toBe(true);
    });

    it("counts only the cards the runtime that runs it can use", () => {
        const amd = { ramBytes: 32 * GIB, gpus: [{ vendor: "amd" as const, name: "AMD Radeon RX 7900 XTX", vramBytes: 24 * GIB, unified: false }] };
        const onOllama = machineVerdicts(amd, ["ollama"]).models.find((model) => model.id === "llama3.1-8b")!;
        const onLlama = machineVerdicts(amd, ["llamacpp", "ollama"]).models.find((model) => model.id === "llama3.1-8b")!;
        expect(onOllama.runtime.here).toBe("ollama");
        expect(onLlama.runtime.here).toBe("llamacpp");
        expect(onLlama.best.toksPerSec!).toBeGreaterThan(onOllama.best.toksPerSec!);
    });
});

describe("runtime choice", () => {
    it("names the fastest runtime per hardware and what runs it here", () => {
        expect(hardwareClass(null)).toBe("cpu");
        expect(chooseRuntime("text", "apple", ["ollama"])).toEqual({ best: "mlx", bestReason: "apple-mlx", here: "ollama", hereReason: "only-here" });
        expect(chooseRuntime("text", "amd", ["llamacpp", "ollama"])).toMatchObject({ best: "llamacpp", here: "llamacpp", hereReason: "vendor-cards" });
        expect(chooseRuntime("text", "nvidia", ["llamacpp", "ollama"])).toMatchObject({ best: "llamacpp", bestReason: "gguf-native" });
        expect(chooseRuntime("image", "nvidia", ["llamacpp", "ollama"])).toMatchObject({ best: "comfyui", here: null });
    });
});

describe("vLLM and SGLang in the runtime choice", () => {
    const facts = (over: Partial<{ eligible: boolean; fitsWhole: boolean; agentic: boolean }> = {}) => ({ eligible: true, fitsWhole: true, agentic: false, ...over });
    const all = ["vllm", "sglang", "llamacpp", "ollama"] as const;

    it("picks vLLM on NVIDIA cards that hold the whole model, and SGLang for agent work", () => {
        expect(chooseRuntime("text", "nvidia", all, facts())).toEqual({ best: "vllm", bestReason: "batching", here: "vllm", hereReason: "batching" });
        expect(chooseRuntime("text", "nvidia", all, facts({ agentic: true }))).toMatchObject({ best: "sglang", here: "sglang", hereReason: "prefix-cache" });
    });

    it("keeps llama.cpp where the cards cannot run them or the model does not fit whole", () => {
        expect(chooseRuntime("text", "nvidia", all, facts({ eligible: false }))).toMatchObject({ best: "llamacpp", here: "llamacpp" });
        expect(chooseRuntime("text", "nvidia", all, facts({ fitsWhole: false }))).toMatchObject({ best: "llamacpp", here: "llamacpp" });
        expect(chooseRuntime("text", "amd", all, facts())).toMatchObject({ best: "llamacpp", here: "llamacpp" });
    });

    it("is unchanged without the facts", () => {
        expect(chooseRuntime("text", "nvidia", all)).toEqual(chooseRuntime("text", "nvidia", ["llamacpp", "ollama"]));
    });
});
