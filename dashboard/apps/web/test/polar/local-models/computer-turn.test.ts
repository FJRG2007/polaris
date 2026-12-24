import type * as core from "@polaris/core";
import { describe, expect, it } from "vitest";
import * as turn from "@/lib/polar/local-models/computer-turn";

const GIB = 1024 ** 3;
const REF = { runnerId: "0193f6a4-7b2c-7d3e-8f4a-5b6c7d8e9f01", server: "ollama" as const, host: "loopback", model: "qwen3:8b" };

const machine = (ramGiB: number, vramGiB: number): core.LocalHardware => ({
    cpu: { model: "CPU", cores: 8 },
    ramBytes: ramGiB * GIB,
    gpus: vramGiB > 0 ? [{ vendor: "nvidia", name: "GPU", vramBytes: vramGiB * GIB, unified: false }] : []
});

describe("wantedContext", () => {
    it("is 8192 for a turn without tools, never the model's trained maximum", () => {
        expect(turn.wantedContext(false, { hardware: machine(64, 24), sizeBytes: 5 * GIB })).toBe(8192);
    });

    it("is 8192 when the computer reports too little to tell", () => {
        expect(turn.wantedContext(true, { hardware: null, sizeBytes: 5 * GIB })).toBe(8192);
        expect(turn.wantedContext(true, { hardware: machine(32, 12), sizeBytes: null })).toBe(8192);
    });

    it("gives a turn with tools 32768 when the model stays on the card with it", () => {
        expect(turn.wantedContext(true, { hardware: machine(32, 24), sizeBytes: 5 * GIB })).toBe(32_768);
    });

    it("gives the largest context that keeps the model on the card, never less than 8192", () => {
        const context = turn.wantedContext(true, { hardware: machine(32, 8), sizeBytes: 5 * GIB });
        expect(context).toBeGreaterThan(8192);
        expect(context).toBeLessThan(32_768);
        expect(context % 1024).toBe(0);
        // 5 GiB of weights on an 8 GiB card leaves no room beyond the chat context.
        expect(turn.wantedContext(true, { hardware: machine(32, 6), sizeBytes: 5.2 * GIB })).toBe(8192);
    });
});

describe("stableContext", () => {
    it("sends a model the same context on every turn, so Ollama never loads it again", () => {
        const cache = new Map<string, number>();
        expect(turn.stableContext("m", 8192, cache)).toBe(8192);
        expect(turn.stableContext("m", 8192, cache)).toBe(8192);
        expect(turn.stableContext("m", 32_768, cache)).toBe(32_768);
        // A chat turn after an agent turn keeps the larger context.
        expect(turn.stableContext("m", 8192, cache)).toBe(32_768);
        expect(turn.stableContext("other", 8192, cache)).toBe(8192);
    });

    it("forgets the oldest model past the limit", () => {
        const cache = new Map<string, number>();
        for (let at = 0; at <= turn.CONTEXT_CACHE_MAX; at++) turn.stableContext(`m${at}`, 8192, cache);
        expect(cache.size).toBe(turn.CONTEXT_CACHE_MAX);
        expect(cache.has("m0")).toBe(false);
    });
});

describe("computerTurnOptions", () => {
    const facts = { hardware: machine(32, 24), sizeBytes: 5 * GIB };

    it("carries the call's samplers and, for Ollama, the context", () => {
        const options = turn.computerTurnOptions(REF, { temperature: 0.3, maxOutputTokens: 900, stopSequences: ["END"], seed: 7 }, true, facts, new Map());
        expect(options).toEqual({ temperature: 0.3, maxTokens: 900, stop: ["END"], seed: 7, contextLength: 32_768 });
    });

    it("drops a sampler out of range instead of the turn", () => {
        expect(turn.computerTurnOptions(REF, { temperature: 9, topP: 0.9 }, false, facts, new Map())).toEqual({ topP: 0.9, contextLength: 8192 });
    });

    it("sends no context to a server that sets it at load time", () => {
        expect(turn.computerTurnOptions({ ...REF, server: "lmstudio" }, { topK: 40 }, true, facts, new Map())).toEqual({ topK: 40 });
    });

    it("keeps the context per model and computer", () => {
        const cache = new Map<string, number>();
        turn.computerTurnOptions(REF, {}, true, facts, cache);
        expect(turn.computerTurnOptions(REF, {}, false, facts, cache).contextLength).toBe(32_768);
        expect(turn.computerTurnOptions({ ...REF, runnerId: "another" }, {}, false, facts, cache).contextLength).toBe(8192);
    });
});
