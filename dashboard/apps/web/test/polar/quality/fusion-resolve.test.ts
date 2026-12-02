/**
 * Which models a Fusion request runs on for one person: only models they can
 * resolve (their own access and keys), the request's panel over the preset's,
 * the shared key's ceiling, the per-person rate, and each panel answer's
 * usage recorded under the model that gave it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LanguageModelV4 } from "@/lib/polar/credit";

const state = vi.hoisted(() => ({
    resolved: [] as Array<{ provider: string; model: string }>,
    refuse: new Set<string>(),
    instance: new Set<string>(),
    limit: false,
    rateOk: true,
    recorded: [] as Array<Record<string, unknown>>,
    settings: {
        compressChat: "off",
        compressApi: "off",
        presets: [] as unknown[],
        defaultPreset: null as string | null
    }
}));

function fake(id: string): LanguageModelV4 {
    return {
        specificationVersion: "v4",
        provider: "test",
        modelId: id,
        supportedUrls: {},
        async doGenerate() {
            return {
                content: [{ type: "text", text: `answer from ${id}` }],
                finishReason: { unified: "stop", raw: "stop" },
                usage: {
                    inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
                    outputTokens: { total: 5, text: 5, reasoning: undefined }
                },
                warnings: []
            };
        },
        async doStream() {
            throw new Error("unused");
        }
    };
}

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/session", () => ({ requireUser: vi.fn(), getSession: vi.fn() }));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: vi.fn(async () => ({ ok: state.rateOk, retryAfterMs: 30_000 }))
}));
vi.mock("@/lib/polar/quality/settings", () => ({ qualitySettings: vi.fn(async () => state.settings) }));
vi.mock("@/lib/polar/usage", () => ({
    answerUsage: (usage: { inputTokens: number; outputTokens: number }) => ({ ...usage, costUsd: null }),
    polarLimitReached: vi.fn(async () => (state.limit ? { used: 1, amount: 1, period: "day" } : null)),
    recordPolarUsage: vi.fn(async (input: Record<string, unknown>) => {
        state.recorded.push(input);
    }),
    routeRecord: () => ({ keyId: null, fellBack: null })
}));
vi.mock("@/lib/polar/models", () => ({
    polarModelOptions: vi.fn(async () => [
        { provider: "a", name: "A", payers: ["own"], models: [option("a", "a1"), option("a", "a2")] },
        { provider: "b", name: "B", payers: ["own"], models: [option("b", "b1")] }
    ]),
    resolvePolarModel: vi.fn(async (_user: string, choice: { provider: string; model: string }) => {
        const id = `${choice.provider}/${choice.model}`;
        state.resolved.push({ provider: choice.provider, model: choice.model });
        if (state.refuse.has(id)) return "no_key";
        return {
            model: fake(id),
            option: option(choice.provider, choice.model),
            credential: { provider: choice.provider, source: state.instance.has(id) ? "instance" : "own" }
        };
    }),
    answeredBy: (resolved: { option: unknown; credential: unknown }) => resolved
}));

function option(provider: string, model: string) {
    return {
        provider,
        providerName: provider.toUpperCase(),
        model,
        name: model,
        reasoning: false,
        attachment: false,
        contextTokens: 100_000,
        providerContextTokens: null,
        costInput: null,
        costOutput: null,
        inputs: [],
        releaseDate: null
    };
}

const { resolveFusion, fusionChoiceOf } = await import("@/lib/polar/quality/fusion-resolve");
const access = { use: true } as never;
const signals = { files: 0, tools: false, contextChars: 0, lastChars: 0 };
const choice = (model = "fusion") => ({ kind: "language" as const, provider: "fusion", model, intelligence: "balanced" as const, payer: null });
const call = { prompt: [{ role: "user", content: [{ type: "text", text: "q" }] }] } as never;

beforeEach(() => {
    state.resolved.length = 0;
    state.refuse.clear();
    state.instance.clear();
    state.limit = false;
    state.rateOk = true;
    state.recorded.length = 0;
    state.settings = { compressChat: "off", compressApi: "off", presets: [], defaultPreset: null };
});

describe("resolving Fusion", () => {
    it("reads fusion ids and nothing else", () => {
        expect(fusionChoiceOf("fusion")?.model).toBe("fusion");
        expect(fusionChoiceOf("fusion:team-1")?.model).toBe("fusion:team-1");
        expect(fusionChoiceOf("fusion/fusion:x")?.model).toBe("fusion:x");
        expect(fusionChoiceOf("fusion:Bad Name")).toBeNull();
        expect(fusionChoiceOf("openai/gpt-5")).toBeNull();
    });

    it("picks its own panel across providers, and the judge is Automatic", async () => {
        const resolved = await resolveFusion("u1", choice(), signals, access);
        expect(typeof resolved).toBe("object");
        // Judge first (Automatic), then one model per provider, then a second of a.
        expect(state.resolved[0]).toEqual({ provider: "auto", model: "auto" });
        expect(state.resolved.slice(1).map((entry) => `${entry.provider}/${entry.model}`).sort()).toEqual(["a/a1", "a/a2", "b/b1"]);
    });

    it("runs the request's own panel and judge, and records each panel call", async () => {
        const resolved = await resolveFusion("u1", choice(), signals, access, {
            request: { panel: ["a/a1", "b/b1"], judge: "a/a2", strategy: "select" },
            surface: "api"
        });
        if (typeof resolved === "string") throw new Error(resolved);
        expect(resolved.option.model).toBe("a2");
        const result = await (resolved.model as LanguageModelV4).doGenerate(call);
        expect(result.content[0]).toMatchObject({ type: "text", text: "answer from a/a2" });
        await new Promise((next) => setTimeout(next, 0));
        expect(state.recorded.map((entry) => `${entry.provider}/${entry.model}:${entry.surface}`).sort()).toEqual([
            "a/a1:api",
            "b/b1:api"
        ]);
        expect(state.recorded[0]).toMatchObject({ userId: "u1", usage: { inputTokens: 10, outputTokens: 5 } });
    });

    it("leaves off a member the person cannot use, and refuses when none is left", async () => {
        state.refuse.add("b/b1");
        const kept = await resolveFusion("u1", choice(), signals, access, { request: { panel: ["a/a1", "b/b1"] } });
        if (typeof kept === "string") throw new Error(kept);
        await (kept.model as LanguageModelV4).doGenerate(call);
        await new Promise((next) => setTimeout(next, 0));
        expect(state.recorded.map((entry) => entry.provider)).toEqual(["a"]);
        state.refuse.add("a/a1");
        expect(await resolveFusion("u1", choice(), signals, access, { request: { panel: ["a/a1", "b/b1"] } })).toBe("no_key");
    });

    it("leaves off members on the shared key once its ceiling is reached", async () => {
        state.instance.add("b/b1");
        state.limit = true;
        const resolved = await resolveFusion("u1", choice(), signals, access, { request: { panel: ["a/a1", "b/b1"] } });
        if (typeof resolved === "string") throw new Error(resolved);
        await (resolved.model as LanguageModelV4).doGenerate(call);
        await new Promise((next) => setTimeout(next, 0));
        expect(state.recorded.map((entry) => entry.provider)).toEqual(["a"]);
    });

    it("runs a named preset and refuses a name that does not exist", async () => {
        state.settings.presets = [
            { name: "team", panel: [{ provider: "b", model: "b1" }, { provider: "a", model: "a2" }], judge: null, strategy: "consensus" }
        ];
        const resolved = await resolveFusion("u1", choice("fusion:team"), signals, access);
        expect(typeof resolved).toBe("object");
        expect(state.resolved.slice(1)).toEqual([
            { provider: "b", model: "b1" },
            { provider: "a", model: "a2" }
        ]);
        expect(await resolveFusion("u1", choice("fusion:ghost"), signals, access)).toBe("unknown_model");
        expect(await resolveFusion("u1", choice(), signals, access, { request: { preset: "ghost" } })).toBe("unknown_model");
    });

    it("never puts Fusion on its own panel or behind its own judge", async () => {
        expect(await resolveFusion("u1", choice(), signals, access, { request: { judge: "fusion/fusion" } })).toBe("unknown_model");
        await resolveFusion("u1", choice(), signals, access, { request: { panel: ["fusion/fusion", "a/a1"] } });
        expect(state.resolved.some((entry) => entry.provider === "fusion")).toBe(false);
    });

    it("refuses a run past the per-person rate as a rate limit", async () => {
        state.rateOk = false;
        const resolved = await resolveFusion("u1", choice(), signals, access, { request: { panel: ["a/a1", "b/b1"] } });
        if (typeof resolved === "string") throw new Error(resolved);
        await expect((resolved.model as LanguageModelV4).doGenerate(call)).rejects.toMatchObject({ statusCode: 429 });
        expect(state.recorded).toHaveLength(0);
    });
});
