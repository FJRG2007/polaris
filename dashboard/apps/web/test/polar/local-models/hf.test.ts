/**
 * Hugging Face as a model catalog: a search's answer read field by field, a
 * repository's files grouped into the quantizations a person picks from (with
 * shards, projectors and ambiguous files held back), and the references Ollama
 * pulls - never one that climbs out of a repository.
 */

import { describe, expect, it } from "vitest";
import * as hf from "@/lib/polar/local-models/hf";

const SHA = "a".repeat(64);
const SHA2 = "b".repeat(64);

describe("repository ids and references", () => {
    it("takes owner/name and refuses paths, dots and anything else", () => {
        expect(hf.isRepoId("bartowski/Qwen3-8B-GGUF")).toBe(true);
        expect(hf.isRepoId("unsloth/gemma-3-4b-it-GGUF")).toBe(true);
        expect(hf.isRepoId("../etc")).toBe(false);
        expect(hf.isRepoId("a/../b")).toBe(false);
        expect(hf.isRepoId("owner/na..me")).toBe(false);
        expect(hf.isRepoId("owner/name/extra")).toBe(false);
        expect(hf.isRepoId("owner")).toBe(false);
        expect(hf.isRepoId("owner/name?x=1")).toBe(false);
        expect(hf.isRepoId(42)).toBe(false);
    });

    it("reads and refuses Ollama's hf.co references", () => {
        expect(hf.isHfRef("hf.co/bartowski/Qwen3-8B-GGUF:Q4_K_M")).toBe(true);
        expect(hf.readHfRef("hf.co/bartowski/Qwen3-8B-GGUF:Q4_K_M")).toEqual({
            repo: "bartowski/Qwen3-8B-GGUF",
            quant: "Q4_K_M"
        });
        expect(hf.isHfRef("hf.co/../x:Q4")).toBe(false);
        expect(hf.isHfRef("hf.co/a/b")).toBe(false);
        expect(hf.isHfRef("huggingface.co/a/b:Q4")).toBe(false);
        expect(hf.readHfRef("qwen3:8b")).toBeNull();
    });
});

describe("quantizations in file names", () => {
    it("names the common quantizations, longest first", () => {
        expect(hf.quantOf("Qwen3-8B-Q4_K_M.gguf")).toBe("Q4_K_M");
        expect(hf.quantOf("model.Q8_0.gguf")).toBe("Q8_0");
        expect(hf.quantOf("gemma-3-4b-it-IQ4_XS.gguf")).toBe("IQ4_XS");
        expect(hf.quantOf("Qwen3-30B-A3B-UD-Q4_K_XL.gguf")).toBe("UD-Q4_K_XL");
        expect(hf.quantOf("Q4_K_M/Kimi-K2-Q4_K_M-00001-of-00003.gguf")).toBe("Q4_K_M");
        expect(hf.quantOf("model-bf16.gguf")).toBe("BF16");
        expect(hf.quantOf("README.md")).toBeNull();
    });

    it("orders by bits", () => {
        expect(hf.quantBits("Q2_K")).toBeLessThan(hf.quantBits("Q4_K_M"));
        expect(hf.quantBits("Q4_K_M")).toBeLessThan(hf.quantBits("Q8_0"));
        expect(hf.quantBits("Q8_0")).toBeLessThan(hf.quantBits("F16"));
        expect(hf.quantBits("UD-Q4_K_XL")).toBe(hf.quantBits("Q4_K_XL"));
    });
});

describe("a search", () => {
    it("builds the Hub's address with the format, the sort and a capped query", () => {
        const url = new URL(
            hf.searchUrl(
                hf.normalizeQuery({ query: "  qwen3\u0000 ", format: "gguf", sort: "likes" })
            )
        );
        expect(url.origin).toBe("https://huggingface.co");
        expect(url.pathname).toBe("/api/models");
        expect(url.searchParams.get("search")).toBe("qwen3");
        expect(url.searchParams.get("filter")).toBe("gguf");
        expect(url.searchParams.get("sort")).toBe("likes");
        expect(url.searchParams.get("limit")).toBe(String(hf.HF_SEARCH_LIMIT));
        expect(hf.normalizeQuery({ query: "x".repeat(500) }).query).toHaveLength(hf.HF_QUERY_MAX);
        expect(hf.normalizeQuery({ format: "safetensors", sort: "random" })).toEqual({
            query: "",
            format: "gguf",
            sort: "downloads"
        });
    });

    it("reads hits field by field and drops what is not a public model", () => {
        const hits = hf.readSearch(
            [
                {
                    id: "bartowski/Qwen2.5-VL-7B-Instruct-GGUF",
                    downloads: 1200,
                    likes: 30,
                    tags: ["gguf", "vision"],
                    pipeline_tag: "image-text-to-text",
                    lastModified: "2026-10-01T00:00:00.000Z"
                },
                { id: "someone/private-GGUF", private: true },
                { id: "../../etc/passwd" },
                {
                    modelId: "nomic-ai/nomic-embed-text-v1.5-GGUF",
                    downloads: "many",
                    gated: "auto",
                    pipeline_tag: "sentence-similarity"
                },
                "not an object",
                null
            ],
            "gguf"
        );
        expect(hits.map((hit) => hit.id)).toEqual([
            "bartowski/Qwen2.5-VL-7B-Instruct-GGUF",
            "nomic-ai/nomic-embed-text-v1.5-GGUF"
        ]);
        expect(hits[0]).toMatchObject({
            author: "bartowski",
            downloads: 1200,
            likes: 30,
            gated: false,
            uses: ["vision"],
            updated: "2026-10-01T00:00:00.000Z"
        });
        expect(hits[1]).toMatchObject({ downloads: 0, gated: true, uses: ["embedding"] });
        expect(hf.readSearch({ error: "rate limited" }, "gguf")).toEqual([]);
    });
});

describe("one repository", () => {
    const body = {
        id: "bartowski/gemma-3-4b-it-GGUF",
        tags: ["gguf"],
        pipeline_tag: "image-text-to-text",
        gguf: { total: 3_880_000_000, architecture: "gemma3", context_length: 131072 },
        cardData: { license: "gemma" },
        siblings: [
            {
                rfilename: "gemma-3-4b-it-Q4_K_M.gguf",
                size: 2_490_000_000,
                lfs: { sha256: SHA, size: 2_490_000_000 }
            },
            {
                rfilename: "gemma-3-4b-it-Q8_0.gguf",
                lfs: { sha256: SHA2.toUpperCase(), size: 4_130_000_000 }
            },
            { rfilename: "mmproj-gemma-3-4b-it-f16.gguf", size: 851_000_000 },
            { rfilename: "gemma-3-4b-it-IQ4_XS-00001-of-00002.gguf", size: 1_000_000_000 },
            { rfilename: "gemma-3-4b-it-IQ4_XS-00002-of-00002.gguf", size: 1_000_000_000 },
            { rfilename: "a/gemma-Q6_K.gguf", size: 3 },
            { rfilename: "b/gemma-Q6_K.gguf", size: 3 },
            { rfilename: "../escape-Q5_K_M.gguf", size: 9 },
            { rfilename: "README.md", size: 10 }
        ]
    };

    it("groups files into quantizations with sizes and lower-case hashes", () => {
        const repo = hf.readRepo(body)!;
        expect(repo.paramsB).toBe(3.88);
        expect(repo.contextLength).toBe(131072);
        expect(repo.architecture).toBe("gemma3");
        expect(repo.license).toBe("gemma");
        expect(repo.projector?.sizeBytes).toBe(851_000_000);
        expect(repo.uses).toContain("vision");
        const q4 = repo.quants.find((quant) => quant.quant === "Q4_K_M")!;
        expect(q4).toMatchObject({ sizeBytes: 2_490_000_000, sharded: false, blocked: null });
        expect(q4.files[0]!.sha256).toBe(SHA);
        const q8 = repo.quants.find((quant) => quant.quant === "Q8_0")!;
        expect(q8.sizeBytes).toBe(4_130_000_000);
        expect(q8.files[0]!.sha256).toBe(SHA2);
    });

    it("holds back shards, ambiguous names and files outside the repository", () => {
        const repo = hf.readRepo(body)!;
        expect(repo.quants.find((quant) => quant.quant === "IQ4_XS")).toMatchObject({
            sharded: true,
            blocked: "sharded",
            sizeBytes: 2_000_000_000
        });
        expect(repo.quants.find((quant) => quant.quant === "Q6_K")?.blocked).toBe("ambiguous");
        expect(repo.quants.find((quant) => quant.quant === "Q5_K_M")).toBeUndefined();
        expect(repo.quants.map((quant) => quant.quant)).not.toContain("F16");
    });

    it("lists the smallest quantizations first", () => {
        const bits = hf.readRepo(body)!.quants.map((quant) => quant.bits);
        expect([...bits].sort((a, b) => a - b)).toEqual(bits);
    });

    it("names Ollama's reference only for what it can pull", () => {
        const repo = hf.readRepo(body)!;
        const q4 = repo.quants.find((quant) => quant.quant === "Q4_K_M")!;
        expect(hf.ollamaRef(repo, q4)).toBe("hf.co/bartowski/gemma-3-4b-it-GGUF:Q4_K_M");
        expect(hf.isHfRef(hf.ollamaRef(repo, q4))).toBe(true);
        expect(
            hf.ollamaRef(
                repo,
                repo.quants.find((quant) => quant.quant === "IQ4_XS")!
            )
        ).toBeNull();
    });

    it("marks every quantization of an MLX repository as not downloadable here", () => {
        const repo = hf.readRepo(
            {
                id: "mlx-community/Qwen3-8B-4bit",
                tags: ["mlx"],
                siblings: [{ rfilename: "model.safetensors", size: 4_000_000_000 }]
            },
            "mlx"
        )!;
        expect(repo.format).toBe("mlx");
        expect(repo.totalBytes).toBe(4_000_000_000);
        expect(repo.quants).toEqual([]);
        expect(repo.paramsB).toBe(8);
    });

    it("reads the size off the name when the Hub did not count the parameters", () => {
        expect(hf.paramsOf(null, "unsloth/Qwen3-30B-A3B-GGUF")).toBe(30);
        expect(hf.paramsOf(null, "ggml-org/gemma-3-270m-GGUF")).toBe(0.27);
        expect(hf.paramsOf(null, "owner/no-size")).toBeNull();
        expect(hf.paramsOf(null, "llama-3.3-70b-versatile")).toBe(70);
    });

    it("is null for a private, disabled or malformed answer", () => {
        expect(hf.readRepo({ ...body, private: true })).toBeNull();
        expect(hf.readRepo({ ...body, id: "../x" })).toBeNull();
        expect(hf.readRepo("nope")).toBeNull();
        expect(() => hf.repoUrl("../x")).toThrow();
        expect(hf.repoUrl("a/b")).toBe("https://huggingface.co/api/models/a/b?blobs=true");
    });
});
