/**
 * Which engine reads which setting, both ways: what Ollama ignores that
 * llama.cpp honors, what each reads once per server, per model or per answer
 * - the one table the mapping and the screen both read - and the words for
 * llama.cpp in both locales.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { flattenCatalog, type Catalog } from "@polaris/core";
import * as params from "@/lib/polar/local-models/params";

const LOAD_KEYS = Object.keys(params.loadParamsSchema.shape) as params.LoadKey[];
const INFERENCE_KEYS = Object.keys(params.inferenceParamsSchema.shape) as params.InferenceKey[];

describe("the params-honored matrix", () => {
    it("says, for every engine, how every setting is read", () => {
        for (const engine of params.ENGINES) {
            expect(Object.keys(params.ENGINE_SUPPORT[engine].load).sort()).toEqual([...LOAD_KEYS].sort());
            expect(Object.keys(params.ENGINE_SUPPORT[engine].inference).sort()).toEqual([...INFERENCE_KEYS].sort());
        }
    });

    it("has llama.cpp honor what Ollama ignores", () => {
        const ollama = params.ENGINE_SUPPORT.ollama.load;
        const llama = params.ENGINE_SUPPORT.llamacpp.load;
        const ignoredByOllama = LOAD_KEYS.filter((key) => ollama[key] === "ignored").sort();
        expect(ignoredByOllama).toEqual(["draftMax", "draftMin", "draftModel", "ropeFreqBase", "ropeFreqScale", "useMlock"]);
        for (const key of ignoredByOllama) expect(llama[key]).toBe("model");
        expect(LOAD_KEYS.filter((key) => llama[key] === "ignored")).toEqual([]);
    });

    it("has Ollama read flash attention and the KV cache per server, llama.cpp per model", () => {
        expect(params.ENGINE_SUPPORT.ollama.load.flashAttention).toBe("server");
        expect(params.ENGINE_SUPPORT.ollama.load.kvCacheType).toBe("server");
        expect(params.ENGINE_SUPPORT.llamacpp.load.flashAttention).toBe("model");
        expect(params.ENGINE_SUPPORT.llamacpp.load.kvCacheType).toBe("model");
    });

    it("has llama.cpp take top-k, min-p and the repeat penalty per answer, where Ollama takes them only as a default", () => {
        expect(params.notPerRequest("ollama", { topK: 20, minP: 0.1, repeatPenalty: 1.1 })).toEqual(["topK", "minP", "repeatPenalty"]);
        expect(params.notPerRequest("llamacpp", { topK: 20, minP: 0.1, repeatPenalty: 1.1, temperature: 0.4 })).toEqual([]);
    });

    it("lists what an engine ignores of what is set", () => {
        const load: params.LoadParams = { contextLength: 8192, useMlock: true, ropeFreqBase: 1e6, draftModel: "hf.co/a/b:Q8_0", draftMax: 8, flashAttention: "on" };
        expect(params.ignoredLoad("ollama", load)).toEqual(["useMlock", "ropeFreqBase", "draftModel", "draftMax"]);
        expect(params.ignoredLoad("llamacpp", load)).toEqual([]);
    });
});

describe("the settings", () => {
    it("take an engine, and read a stored one as Ollama unless it names another", () => {
        expect(params.modelSettingSchema.parse({ engine: "llamacpp" }).engine).toBe("llamacpp");
        expect(params.modelSettingSchema.parse({}).engine).toBeUndefined();
        expect(params.modelSettingSchema.parse({ engine: "vllm" }).engine).toBe("vllm");
        expect(params.modelSettingSchema.safeParse({ engine: "tgi" }).success).toBe(false);
        expect(params.engineOf("sglang")).toBe("sglang");
        expect(params.engineOf("llamacpp")).toBe("llamacpp");
        expect(params.engineOf("anything")).toBe("ollama");
        expect(params.engineOf(null)).toBe("ollama");
    });

    it("bound the new load settings", () => {
        expect(params.loadParamsSchema.safeParse({ draftMax: 0 }).success).toBe(false);
        expect(params.loadParamsSchema.safeParse({ draftMax: 65 }).success).toBe(false);
        expect(params.loadParamsSchema.safeParse({ draftMin: -1 }).success).toBe(false);
        expect(params.loadParamsSchema.safeParse({ kvCacheType: "q5_1" }).success).toBe(false);
        expect(params.loadParamsSchema.safeParse({ flashAttention: "maybe" }).success).toBe(false);
        expect(params.loadParamsSchema.safeParse({ draftMax: 16, draftMin: 2, kvCacheType: "q8_0", flashAttention: "on" }).success).toBe(true);
    });

    it("lay llama.cpp's samplers over a request only for llama.cpp", () => {
        const preset = { inference: { topK: 20, minP: 0.05, repeatPenalty: 1.1 }, systemPrompt: "" };
        const body = { messages: [{ role: "user", content: "hi" }] };
        expect(params.overlayRequest(body, preset, "m", "llamacpp")).toMatchObject({ top_k: 20, min_p: 0.05, repeat_penalty: 1.1 });
        const ollama = params.overlayRequest(body, preset, "m");
        expect(ollama).not.toHaveProperty("top_k");
        expect(params.overlayRequest({ ...body, min_p: 0.2 }, preset, "m", "llamacpp")).toMatchObject({ min_p: 0.2 });
    });
});

describe("the words", () => {
    const read = (locale: string) =>
        flattenCatalog(JSON.parse(readFileSync(resolve(__dirname, `../../../messages/${locale}/polar.json`), "utf8")) as Catalog);
    it("for llama.cpp exist in both locales, key for key", () => {
        const keys = (catalog: Map<string, string>) => [...catalog.keys()].filter((key) => key.startsWith("localModels.studio.llama.")).sort();
        const en = keys(read("en-US"));
        expect(en.length).toBeGreaterThan(30);
        expect(keys(read("es-ES"))).toEqual(en);
        for (const code of ["memory", "load", "architecture", "draft", "port", "gpu", "image", "exited", "start", "file"]) {
            expect(en).toContain(`localModels.studio.llama.failure.${code}`);
        }
    });
});
