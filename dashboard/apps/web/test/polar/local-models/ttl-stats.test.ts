/**
 * The idle TTL on top of Ollama's keep-alive (which models to unload, which
 * to give their time back), and the speed of an answer measured from its own
 * stream: time to the first token and tokens per second.
 */

import { describe, expect, it } from "vitest";
import { keepAlivePlan, readExpiry } from "@/lib/polar/local-models/ttl";
import * as stats from "@/lib/polar/local-models/stats";

const NOW = Date.parse("2026-11-30T12:00:00Z");
const MIN = 60_000;

describe("keepAlivePlan", () => {
    const settings = new Map([
        ["a", { idleMinutes: 10 }],
        ["b", { idleMinutes: 0 }],
        ["c", { idleMinutes: 30 }]
    ]);

    it("unloads a model unused past its idle time", () => {
        const plan = keepAlivePlan([{ tag: "a", expiresAt: NOW + 5 * MIN }], settings, new Map([["a", NOW - 11 * MIN]]), NOW);
        expect(plan).toEqual([{ tag: "a", action: "unload" }]);
    });

    it("gives the rest of its time back to one Ollama would keep for its own default", () => {
        const plan = keepAlivePlan([{ tag: "c", expiresAt: NOW + 5 * MIN }], settings, new Map([["c", NOW - 10 * MIN]]), NOW);
        expect(plan).toEqual([{ tag: "c", action: "keep", seconds: 20 * 60 }]);
    });

    it("leaves one already expiring when it should, and one with the server's own time", () => {
        expect(keepAlivePlan([{ tag: "a", expiresAt: NOW + 5 * MIN }], settings, new Map([["a", NOW - 5 * MIN]]), NOW)).toEqual([]);
        expect(keepAlivePlan([{ tag: "b", expiresAt: null }], settings, new Map(), NOW)).toEqual([]);
        expect(keepAlivePlan([{ tag: "unknown", expiresAt: null }], settings, new Map(), NOW)).toEqual([]);
    });

    it("gives a model never seen answering its full time from now, unless Ollama lets it go sooner", () => {
        expect(keepAlivePlan([{ tag: "a", expiresAt: null }], settings, new Map(), NOW)).toEqual([{ tag: "a", action: "keep", seconds: 600 }]);
        expect(keepAlivePlan([{ tag: "a", expiresAt: NOW + 4 * MIN }], settings, new Map(), NOW)).toEqual([]);
    });

    it("reads Ollama's expiry, a year out or more as kept forever", () => {
        expect(readExpiry("2026-11-30T12:05:00Z", NOW)).toBe(NOW + 5 * MIN);
        expect(readExpiry("2318-01-01T00:00:00Z", NOW)).toBeNull();
        expect(readExpiry("garbage", NOW)).toBeNull();
        expect(readExpiry(5, NOW)).toBeNull();
    });
});

describe("answer stats", () => {
    it("counts the first token in the wait and the rest over the writing", () => {
        expect(stats.sampleOf({ startedAt: 0, firstTokenAt: 400, endedAt: 2400, outputTokens: 101 })).toEqual({ at: 2400, ttftMs: 400, outputTokens: 101, tokensPerSecond: 50 });
        expect(stats.sampleOf({ startedAt: 0, firstTokenAt: null, endedAt: 10, outputTokens: null })).toMatchObject({ ttftMs: null, tokensPerSecond: null });
    });

    it("summarizes by the median", () => {
        const at = (ttftMs: number, tokensPerSecond: number | null) => ({ at: 1, ttftMs, outputTokens: 10, tokensPerSecond });
        expect(stats.summarize([at(100, 10), at(300, null), at(200, 30)])).toEqual({ ttftMs: 200, tokensPerSecond: 20, answers: 3, lastAt: 1 });
        expect(stats.summarize([])).toEqual({ ttftMs: null, tokensPerSecond: null, answers: 0, lastAt: null });
    });

    it("tells a token from a role line and reads the usage line", () => {
        expect(stats.carriesToken('data: {"choices":[{"delta":{"role":"assistant","content":""}}]}')).toBe(false);
        expect(stats.carriesToken('data: {"choices":[{"delta":{"content":"Hi"}}]}')).toBe(true);
        expect(stats.carriesToken('data: {"choices":[{"delta":{"reasoning":"Let"}}]}')).toBe(true);
        expect(stats.usageTokens('data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":42}}')).toBe(42);
        expect(stats.usageTokens("data: [DONE]")).toBeNull();
    });

    it("meters a stream as it passes, untouched, and reports once", async () => {
        const encoder = new TextEncoder();
        const chunks = [
            'data: {"choices":[{"delta":{"role":"assistant","content":""}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"Hel',
            'lo"}}]}\n\ndata: {"choices":[],"usage":{"completion_tokens":11}}\n\ndata: [DONE]\n\n'
        ];
        const source = new ReadableStream<Uint8Array>({
            start(controller) {
                for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
                controller.close();
            }
        });
        let clock = 1000;
        const reports: stats.AnswerSample[] = [];
        const metered = stats.meterStream(source, 900, (sample) => reports.push(sample), () => (clock += 100));
        const text = await new Response(metered).text();
        expect(text).toBe(chunks.join(""));
        expect(reports).toHaveLength(1);
        expect(reports[0]!.outputTokens).toBe(11);
        expect(reports[0]!.ttftMs).toBeGreaterThan(0);
        expect(reports[0]!.tokensPerSecond).toBeGreaterThan(0);
    });

    it("reports a canceled stream too", async () => {
        const source = new ReadableStream<Uint8Array>({ pull() {} });
        const reports: stats.AnswerSample[] = [];
        const metered = stats.meterStream(source, 0, (sample) => reports.push(sample));
        await metered.cancel("gone");
        expect(reports).toHaveLength(1);
    });
});
