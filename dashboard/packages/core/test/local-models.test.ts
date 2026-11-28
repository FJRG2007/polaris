import { describe, expect, it } from "vitest";
import * as protocol from "../src/runner-protocol";
import * as models from "../src/local-models/index";
import { resolveOllamaDownload } from "../src/toolchain/ollama";

const GIB = 1024 ** 3;
const catalogue = models.BUNDLED_MODEL_CATALOGUE;
const byId = (id: string) => catalogue.models.find((model) => model.id === id)!;

const laptop: models.LocalHardware = { cpu: { model: "i7", cores: 8 }, ramBytes: 16 * GIB, gpus: [], freeDiskBytes: 200 * GIB };
const rtx4070: models.LocalHardware = {
    cpu: { model: "Ryzen", cores: 16 },
    ramBytes: 32 * GIB,
    gpus: [{ vendor: "nvidia", name: "RTX 4070", vramBytes: 12 * GIB, unified: false }],
    freeDiskBytes: 500 * GIB
};
const m3: models.LocalHardware = {
    cpu: { model: "Apple M3", cores: 8 },
    ramBytes: 16 * GIB,
    gpus: [{ vendor: "apple", name: "Apple M3", vramBytes: 16 * GIB, unified: true }]
};

describe("local model catalogue", () => {
    it("ships a valid catalogue with unique ids and tags", () => {
        expect(catalogue.models.length).toBeGreaterThan(10);
        expect(new Set(catalogue.models.map((model) => model.id)).size).toBe(catalogue.models.length);
        const tags = catalogue.models.flatMap((model) => model.variants.map((variant) => variant.tag));
        expect(new Set(tags).size).toBe(tags.length);
    });

    it("keeps the good entries of a fetched catalogue and refuses one that is not a catalogue", () => {
        const fetched = { ...catalogue, models: [catalogue.models[0], { id: "Bad Id", name: "" }] };
        expect(models.readModelCatalogue(fetched)?.models).toEqual([catalogue.models[0]]);
        expect(models.readModelCatalogue({ version: 2 })).toBeNull();
        expect(models.readModelCatalogue("nope")).toBeNull();
    });

    it("refuses a tag that is not an Ollama tag", () => {
        expect(models.ollamaTagSchema.safeParse("qwen3:8b").success).toBe(true);
        expect(models.ollamaTagSchema.safeParse("hf.co/x/y:q4").success).toBe(false);
        expect(models.ollamaTagSchema.safeParse("../etc:passwd").success).toBe(false);
    });
});

describe("fit", () => {
    it("puts an 8B model wholly on a 12 GiB card, and fast", () => {
        const fit = models.bestVariant(byId("qwen3-8b"), rtx4070);
        expect(fit.estimate.placement).toBe("gpu");
        expect(fit.estimate.fit).toBe("fits");
        expect(fit.estimate.speed).toBe("fast");
        // Q8_0 (8.9 GB) plus cache and overhead still fits in 90% of 12 GiB.
        expect(fit.variant.quant).toBe("Q8_0");
    });

    it("splits a 32B model across card and RAM and calls it slow", () => {
        const fit = models.bestVariant(byId("qwen3-32b"), rtx4070);
        expect(fit.estimate.placement).toBe("split");
        expect(fit.variant.quant).toBe("Q4_K_M");
        expect(["slow", "no"]).toContain(fit.estimate.fit);
    });

    it("says a 70B model does not fit a 16 GiB laptop", () => {
        expect(models.bestVariant(byId("llama3-1-70b"), laptop).estimate.fit).toBe("no");
    });

    it("runs a small model on CPU only", () => {
        const fit = models.bestVariant(byId("qwen3-1-7b"), laptop);
        expect(fit.estimate.placement).toBe("cpu");
        expect(fit.estimate.gpuShare).toBe(0);
        expect(fit.estimate.fit).not.toBe("no");
    });

    it("plans a Mac against two thirds of its unified memory", () => {
        expect(models.gpuBudget(m3).bytes).toBe(Math.round(16 * GIB * 0.66));
        expect(models.bestVariant(byId("qwen3-14b"), m3).estimate.fit).toBe("no");
        expect(models.bestVariant(byId("qwen3-8b"), m3).estimate.placement).toBe("gpu");
    });

    it("reads an active-parameter MoE faster than its size suggests", () => {
        const moe = byId("qwen3-30b");
        const dense = byId("qwen3-32b");
        const big: models.LocalHardware = { ...rtx4070, gpus: [{ vendor: "nvidia", name: "RTX 4090", vramBytes: 24 * GIB, unified: false }] };
        const a = models.estimateFit(moe, moe.variants[0]!, big);
        const b = models.estimateFit(dense, dense.variants[0]!, big);
        expect(a.tokensPerSecond).toBeGreaterThan(b.tokensPerSecond * 5);
    });

    it("flags a download the disk cannot hold", () => {
        const full = { ...laptop, freeDiskBytes: 2 * GIB };
        expect(models.estimateFit(byId("qwen3-8b"), byId("qwen3-8b").variants[0]!, full).disk).toBe(false);
    });

    it("lists what fits first", () => {
        const fits = models.recommendModels(catalogue, laptop).map((entry) => entry.estimate.fit);
        expect(fits.indexOf("no")).toBeGreaterThan(fits.lastIndexOf("fits"));
    });
});

describe("local install protocol", () => {
    it("takes a pull, a pause and a removal and refuses a bad tag", () => {
        const pull = { v: 1, type: "local.install", requestId: "7d4f7a52-8a9c-4f0e-9b7d-2c5e6f1a3b4c", action: { kind: "pull", tag: "qwen3:8b", sizeBytes: 5 } };
        expect(protocol.parseServerFrame(JSON.stringify(pull)).ok).toBe(true);
        expect(protocol.parseServerFrame(JSON.stringify({ ...pull, action: { kind: "pull", tag: "a b", sizeBytes: 5 } })).ok).toBe(false);
        expect(protocol.SERVER_FRAME_FEATURE["local.install"]).toBe("local-install");
        expect(protocol.RELAYED_SERVER_TYPES).toContain("local.install");
        expect(protocol.RELAYED_SERVER_TYPES).toContain("local.config");
    });

    it("pins an Ollama archive per platform, with the ROCm pack only for AMD", () => {
        expect(resolveOllamaDownload("win32", "x64", false)?.extras).toBeUndefined();
        expect(resolveOllamaDownload("win32", "x64", true)?.extras?.[0]?.url).toContain("ollama-windows-amd64-rocm.zip");
        expect(resolveOllamaDownload("linux", "arm64", true)?.extras).toBeUndefined();
        expect(resolveOllamaDownload("freebsd", "x64", false)).toBeNull();
        for (const [platform, arch] of [["win32", "x64"], ["win32", "arm64"], ["darwin", "arm64"], ["linux", "x64"], ["linux", "arm64"]] as const) {
            const item = resolveOllamaDownload(platform, arch, false)!;
            expect(item.url.startsWith("https://github.com/ollama/ollama/releases/download/")).toBe(true);
            expect(item.sha256).toMatch(/^[0-9a-f]{64}$/);
        }
    });
});
