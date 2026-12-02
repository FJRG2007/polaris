/**
 * A safetensors snapshot for vLLM and SGLang: its name, the files of a Hub
 * repository it takes and how each is checked, the weights' format, which
 * quantized version fits a machine, the download container, and the
 * download's progress read back from its output.
 */

import * as core from "@polaris/core";
import { describe, expect, it } from "vitest";
import * as snapshot from "@/lib/polar/local-models/snapshot";
import * as refs from "@/lib/polar/local-models/snapshot-ref";

const GIB = 1024 ** 3;
const REV = "0123456789abcdef0123456789abcdef01234567";
const SHA = "f".repeat(64);
const nvidia = (vramGiB: number, cards = 1): core.LocalHardware => ({
    cpu: { model: "", cores: 16 },
    ramBytes: 64 * GIB,
    gpus: Array.from({ length: cards }, () => ({ vendor: "nvidia" as const, name: "RTX", vramBytes: vramGiB * GIB, unified: false })),
    freeDiskBytes: 500 * GIB
});

/** What the Hub's model info answers for a repository, trimmed to what is read. */
const hubBody = (over: Record<string, unknown> = {}) => ({
    id: "Qwen/Qwen3-8B",
    sha: REV,
    gated: false,
    pipeline_tag: "text-generation",
    tags: ["safetensors", "conversational"],
    config: { architectures: ["Qwen3ForCausalLM"] },
    safetensors: { total: 8_190_000_000 },
    siblings: [
        { rfilename: "config.json", size: 700, blobId: "a".repeat(40) },
        { rfilename: "tokenizer.json", size: 11_000_000, blobId: "b".repeat(40), lfs: { sha256: "c".repeat(64), size: 11_000_000 } },
        { rfilename: "model-00001-of-00002.safetensors", size: 9e9, lfs: { sha256: SHA, size: 9_000_000_000 } },
        { rfilename: "model-00002-of-00002.safetensors", size: 7e9, lfs: { sha256: "e".repeat(64), size: 7_000_000_000 } },
        { rfilename: "README.md", size: 100, blobId: "d".repeat(40) },
        { rfilename: "original/consolidated.safetensors", size: 16e9, lfs: { sha256: "1".repeat(64), size: 16e9 } },
        { rfilename: ".gitattributes", size: 10, blobId: "2".repeat(40) }
    ],
    ...over
});

describe("a snapshot's name", () => {
    it("is one repository at one commit", () => {
        const ref = refs.snapshotRef("Qwen/Qwen3-8B", REV);
        expect(ref).toBe(`hf.co/Qwen/Qwen3-8B@${REV}`);
        expect(refs.readSnapshotRef(ref)).toEqual({ repo: "Qwen/Qwen3-8B", revision: REV });
        expect(refs.snapshotPath(ref)).toBe(`/models/polaris-snapshots/Qwen/Qwen3-8B/${REV}`);
    });

    it("is never a GGUF reference, an Ollama tag, or a path out of the folder", () => {
        expect(refs.isSnapshotRef("hf.co/bartowski/Qwen3-8B-GGUF:Q4_K_M")).toBe(false);
        expect(refs.isSnapshotRef("llama3:8b")).toBe(false);
        expect(refs.isSnapshotRef(`hf.co/a/b..c@${REV}`)).toBe(false);
        expect(refs.isSnapshotRef(`hf.co/Qwen/Qwen3-8B@${REV.toUpperCase()}`)).toBe(false);
        expect(() => refs.snapshotRef("not a repo", REV)).toThrow();
    });
});

describe("a repository's files", () => {
    it("takes the weights, the configuration and the tokenizer, and nothing else", () => {
        const repo = snapshot.readSnapshotRepo(hubBody())!;
        expect(repo.files.map((file) => file.path)).toEqual(["config.json", "tokenizer.json", "model-00001-of-00002.safetensors", "model-00002-of-00002.safetensors"]);
        expect(repo.weightsBytes).toBe(16_000_000_000);
        expect(repo.blocked).toBeNull();
        expect(repo.format).toBe("bf16");
        expect(repo.paramsB).toBe(8);
        expect(repo.architecture).toBe("Qwen3ForCausalLM");
    });

    it("checks a file git keeps in LFS by its SHA-256, and any other by its blob SHA-1", () => {
        const repo = snapshot.readSnapshotRepo(hubBody())!;
        expect(repo.files[0]).toEqual({ path: "config.json", sizeBytes: 700, sha256: null, gitSha1: "a".repeat(40) });
        expect(repo.files[2]).toMatchObject({ sha256: SHA, gitSha1: null, sizeBytes: 9_000_000_000 });
    });

    it("refuses a repository it cannot check or run", () => {
        expect(snapshot.readSnapshotRepo(hubBody({ siblings: [{ rfilename: "config.json", size: 1, blobId: "a".repeat(40) }] }))!.blocked).toBe("no-safetensors");
        expect(snapshot.readSnapshotRepo(hubBody({ siblings: [{ rfilename: "model.safetensors", size: 1, lfs: { sha256: SHA, size: 1 } }] }))!.blocked).toBe("no-config");
        expect(snapshot.readSnapshotRepo(hubBody({ config: { quantization_config: { quant_method: "bitsandbytes" } } }))!.blocked).toBe("format");
        const unchecked = hubBody({ siblings: [...hubBody().siblings, { rfilename: "extra.json", size: 5 }] });
        expect(snapshot.readSnapshotRepo(unchecked)!.blocked).toBe("unverifiable");
    });

    it("is not a model when private, disabled, or without a commit", () => {
        expect(snapshot.readSnapshotRepo(hubBody({ private: true }))).toBeNull();
        expect(snapshot.readSnapshotRepo(hubBody({ sha: "main" }))).toBeNull();
        expect(snapshot.readSnapshotRepo(null)).toBeNull();
    });

    it("never takes a hidden file, a path that climbs, or the original checkpoint", () => {
        expect(snapshot.snapshotWants("../config.json")).toBe(false);
        expect(snapshot.snapshotWants("a/./b.json")).toBe(false);
        expect(snapshot.snapshotWants(".cache/x.json")).toBe(false);
        expect(snapshot.snapshotWants("original/params.json")).toBe(false);
        expect(snapshot.snapshotWants("tokenizer.model")).toBe(true);
        expect(snapshot.snapshotWants("model.bin")).toBe(false);
    });
});

describe("the weights' format", () => {
    it("is read from the quantization configuration", () => {
        expect(snapshot.weightFormatOf({}, "a/b")).toEqual({ format: "bf16", bits: 16 });
        expect(snapshot.weightFormatOf({ quantization_config: { quant_method: "awq", bits: 4 } }, "a/b")).toEqual({ format: "awq", bits: 4 });
        expect(snapshot.weightFormatOf({ quantization_config: { quant_method: "gptq" } }, "a/b")).toEqual({ format: "gptq", bits: 4 });
        expect(snapshot.weightFormatOf({ quantization_config: { quant_method: "fp8" } }, "a/b")).toEqual({ format: "fp8", bits: 8 });
        expect(snapshot.weightFormatOf({ quantization_config: { quant_method: "compressed-tensors", config_groups: { g: { weights: { num_bits: 4 } } } } }, "a/b-W4A16")).toEqual({ format: "int4", bits: 4 });
        expect(snapshot.weightFormatOf({ quantization_config: { quant_method: "compressed-tensors" } }, "a/b-FP8-dynamic")).toEqual({ format: "fp8", bits: 8 });
        expect(snapshot.weightFormatOf({ quantization_config: { quant_method: "hqq" } }, "a/b")).toBeNull();
    });
});

describe("which version fits", () => {
    const variants = [
        { id: "Qwen/Qwen3-8B", weightsBytes: 16.4e9, paramsB: 8, format: "bf16" as const, bits: 16, blocked: null },
        { id: "Qwen/Qwen3-8B-FP8", weightsBytes: 8.8e9, paramsB: 8, format: "fp8" as const, bits: 8, blocked: null },
        { id: "Qwen/Qwen3-8B-AWQ", weightsBytes: 5.7e9, paramsB: 8, format: "awq" as const, bits: 4, blocked: null },
        { id: "someone/Qwen3-8B-AWQ", weightsBytes: 5.6e9, paramsB: 8, format: "awq" as const, bits: 4, blocked: null },
        { id: "someone/broken", weightsBytes: 1e9, paramsB: 8, format: "bf16" as const, bits: 16, blocked: "unverifiable" as const }
    ];

    it("is the most precise that fits whole on the cards", () => {
        expect(snapshot.chooseVariant(variants, nvidia(48), 8192, 8.9, "Qwen")).toBe("Qwen/Qwen3-8B");
        expect(snapshot.chooseVariant(variants, nvidia(16), 8192, 8.9, "Qwen")).toBe("Qwen/Qwen3-8B-FP8");
    });

    it("prefers the model's own publisher among equals", () => {
        expect(snapshot.chooseVariant(variants, nvidia(8), 8192, 8.9, "Qwen")).toBe("Qwen/Qwen3-8B-AWQ");
        expect(snapshot.chooseVariant(variants, nvidia(8), 8192, 8.9, null)).toBe("someone/Qwen3-8B-AWQ");
    });

    it("leaves out FP8 on a card older than Ampere", () => {
        expect(snapshot.chooseVariant(variants, nvidia(16), 8192, 7.5, "Qwen")).toBe("Qwen/Qwen3-8B-AWQ");
        const ratings = snapshot.rateVariants(variants, nvidia(16), 8192, 7.5);
        expect(ratings.find((rating) => rating.id === "Qwen/Qwen3-8B-FP8")!.refusal).toBe("compute");
    });

    it("rates what does not fit and what cannot be run", () => {
        const ratings = snapshot.rateVariants(variants, nvidia(4), 8192, 8.9);
        expect(ratings.find((rating) => rating.id === "Qwen/Qwen3-8B")!.refusal).toBe("too-large");
        expect(ratings.find((rating) => rating.id === "someone/broken")!.refusal).toBe("blocked");
        expect(snapshot.chooseVariant(variants, nvidia(4), 8192, 8.9, "Qwen")).toBeNull();
    });

    it("never spills to the processor: a model that only fits with system memory does not fit", () => {
        expect(snapshot.chooseVariant(variants.slice(0, 1), nvidia(12), 8192, 8.9, "Qwen")).toBeNull();
    });

    it("splits across several cards", () => {
        expect(snapshot.chooseVariant(variants.slice(0, 1), nvidia(12, 2), 8192, 8.9, "Qwen")).toBe("Qwen/Qwen3-8B");
    });
});

describe("the Hub's search for quantized versions", () => {
    it("asks for safetensors versions quantized from the model", () => {
        const url = new URL(snapshot.quantizedSearchUrl("Qwen/Qwen3-8B"));
        expect(url.origin).toBe("https://huggingface.co");
        expect(url.searchParams.getAll("filter")).toEqual(["base_model:quantized:Qwen/Qwen3-8B", "safetensors"]);
        expect(() => snapshot.quantizedSearchUrl("../x")).toThrow();
    });

    it("reads the model a version was made from", () => {
        expect(snapshot.baseModelOf({ cardData: { base_model: "Qwen/Qwen3-8B" } })).toBe("Qwen/Qwen3-8B");
        expect(snapshot.baseModelOf({ cardData: { base_model: ["Qwen/Qwen3-8B", "x/y"] } })).toBe("Qwen/Qwen3-8B");
        expect(snapshot.baseModelOf({ cardData: { base_model: "not a repo" } })).toBeNull();
    });
});

describe("the download", () => {
    const repo = snapshot.readSnapshotRepo(hubBody())!;
    const ref = refs.snapshotRef(repo.id, repo.revision);

    it("plans every file with what it is checked against", () => {
        const plan = snapshot.planDownload(repo)!;
        expect(plan).toMatchObject({ repo: "Qwen/Qwen3-8B", revision: REV });
        expect(plan.files).toHaveLength(4);
        expect(snapshot.planDownload({ ...repo, blocked: "unverifiable" })).toBeNull();
    });

    it("runs in a pinned image, with nothing that has a line break and the token in the environment only", () => {
        const spec = snapshot.downloadSpec({ project: snapshot.downloadProject("engine-1", ref), ref, plan: snapshot.planDownload(repo), volume: "polaris-ollama-models", token: "hf_abcdefgh12345678" });
        const service = spec.services[0]!;
        expect(service.image).toMatch(/^python:[\w.-]+@sha256:[0-9a-f]{64}$/);
        expect(service.restart).toBe("no");
        expect(service.env!.HF_TOKEN).toBe("hf_abcdefgh12345678");
        for (const value of [...Object.values(service.env!), ...service.entrypoint!]) expect(value).not.toMatch(/[\x00-\x1f]/);
        expect(service.entrypoint!.join(" ")).not.toContain("hf_abcdefgh12345678");
        const plan = JSON.parse(Buffer.from(service.env!.POLARIS_PLAN!, "base64").toString("utf8"));
        expect(plan.dir).toBe(refs.snapshotPath(ref));
        expect(plan.files[0]).toEqual({ path: "config.json", size: 700, sha1: "a".repeat(40) });
        expect(plan.files[2]).toEqual({ path: "model-00001-of-00002.safetensors", size: 9_000_000_000, sha256: SHA });
        const script = /b64decode\('([A-Za-z0-9+/=]+)'\)/.exec(service.entrypoint![2]!)![1]!;
        expect(Buffer.from(script, "base64").toString("utf8")).toBe(snapshot.DOWNLOADER_SCRIPT);
    });

    it("refuses a token that is not one, and needs none for an open model", () => {
        const input = { project: "polaris-snapshot-abc", ref, plan: snapshot.planDownload(repo), volume: "v" };
        expect(() => snapshot.downloadSpec({ ...input, token: "bad token\n" })).toThrow();
        expect(snapshot.downloadSpec({ ...input, token: null }).services[0]!.env).not.toHaveProperty("HF_TOKEN");
    });

    it("removes the folder with the same container", () => {
        const spec = snapshot.downloadSpec({ project: "polaris-snapshot-abc", ref, plan: null, volume: "v", token: null, remove: true });
        expect(JSON.parse(Buffer.from(spec.services[0]!.env!.POLARIS_PLAN!, "base64").toString("utf8"))).toEqual({ dir: refs.snapshotPath(ref), remove: true });
    });

    it("has one name per server and snapshot", () => {
        expect(snapshot.downloadProject("a", ref)).toMatch(/^polaris-snapshot-[0-9a-f]{8}$/);
        expect(snapshot.downloadProject("a", ref)).not.toBe(snapshot.downloadProject("b", ref));
    });
});

describe("the download's progress", () => {
    it("is the last thing the program said, through compose's prefix", () => {
        expect(snapshot.readProgress("")).toBeNull();
        expect(snapshot.readProgress('{"t": "p", "r": 10, "n": 100, "f": 0}\n{"t": "p", "r": 50, "n": 100, "f": 1}\n')).toEqual({ state: "running", received: 50, total: 100 });
        expect(snapshot.readProgress('polaris-snapshot-abc  | {"t": "ok", "r": 100, "n": 100}')).toEqual({ state: "done", received: 100, total: 100 });
        expect(snapshot.readProgress('{"t": "removed"}')).toEqual({ state: "removed" });
    });

    it("names a failure, with the bytes before it, and never an unknown word", () => {
        expect(snapshot.readProgress('{"t": "p", "r": 40, "n": 100, "f": 0}\n{"t": "err", "c": "checksum"}')).toEqual({ state: "failed", code: "checksum", received: 40 });
        expect(snapshot.readProgress('{"t": "err", "c": "<script>"}')).toEqual({ state: "failed", code: "registry", received: 0 });
    });
});
