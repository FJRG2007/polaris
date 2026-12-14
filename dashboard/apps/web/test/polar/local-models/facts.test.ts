/**
 * The marketplace's facts about an open-weight model: parameters, trained
 * context, quantizations and sizes read off the model's own published data,
 * its fit on the picked machine, and the route the cards ask - one page of
 * cards at a time, cached, with the catalog rows backfilled.
 */

import type * as core from "@polaris/core";
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    user: { id: "u1", isAdmin: false } as Record<string, unknown> | null,
    hardware: null as unknown,
    updates: [] as unknown[],
    answers: new Map<string, { status: number; body: unknown }>(),
    asked: [] as string[]
}));

vi.mock("@/lib/polar/access", () => ({
    polarCaller: vi.fn(async () =>
        state.user ? state.user : NextResponse.json({ error: "unauthorized" }, { status: 401 })
    )
}));
vi.mock("@/lib/session", () => ({ sessionCan: vi.fn(async () => true) }));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: vi.fn(async () => ({ ok: true, retryAfterMs: 0 }))
}));
vi.mock("@/lib/safe-fetch", () => ({
    configuredRequest: vi.fn(
        async (address: string, _init: unknown, options: { allowPrivate: boolean }) => {
            expect(options.allowPrivate).toBe(false);
            state.asked.push(address);
            const answer = [...state.answers].find(([prefix]) => address.startsWith(prefix))?.[1];
            return new Response(JSON.stringify(answer?.body ?? {}), {
                status: answer?.status ?? 404
            });
        }
    ),
    readCapped: async (response: Response) => new Uint8Array(await response.arrayBuffer())
}));
vi.mock("@/lib/polar/local-models/targets", async (actual) => ({
    ...(await actual<typeof import("@/lib/polar/local-models/targets")>()),
    listTargets: vi.fn(async () => [
        {
            kind: "computer",
            id: "c1",
            name: "Laptop",
            reason: null,
            hardware: state.hardware,
            kvCacheType: "f16"
        }
    ])
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        modelMarketEntry: {
            // The rows holding a repository's weights: its own Hub row.
            findMany: vi.fn(async (args: { where: { weightsRepo: string } }) => [
                {
                    id: `huggingface:${args.where.weightsRepo}`,
                    source: "huggingface",
                    paramsB: null,
                    contextTokens: null
                }
            ]),
            update: vi.fn(async (args: unknown) => {
                state.updates.push(args);
                return {};
            }),
            updateMany: vi.fn(async (args: unknown) => {
                state.updates.push(args);
                return { count: 1 };
            })
        }
    }
}));

import * as facts from "@/lib/polar/local-models/facts";
import { GET } from "@/app/api/polar/marketplace/local/route";
import { modelFacts, resetHfCache } from "@/lib/polar/local-models/hf-service";

const GIB = 1024 ** 3;
const HUB = "https://huggingface.co/api/models/"; // enigma:allow-private-value - public API host
const RAW = "https://huggingface.co/"; // enigma:allow-private-value - public Hub host

const machine = (ramGiB: number, vramGiB: number): core.LocalHardware => ({
    cpu: { model: "CPU", cores: 8 },
    ramBytes: ramGiB * GIB,
    gpus:
        vramGiB > 0
            ? [{ vendor: "nvidia", name: "Card", vramBytes: vramGiB * GIB, unified: false }]
            : []
});

const ggufInfo = {
    id: "example/Tiny-8B-GGUF",
    gguf: { total: 8_030_000_000, architecture: "llama", context_length: 131_072 },
    siblings: [
        { rfilename: "Tiny-8B-Q4_K_M.gguf", size: Math.round(4.9 * GIB) },
        { rfilename: "Tiny-8B-Q8_0.gguf", size: Math.round(8.5 * GIB) },
        { rfilename: "README.md", size: 100 }
    ]
};

const weightsInfo = {
    id: "example/Tiny-0.5B",
    safetensors: { parameters: { BF16: 494_032_768 }, total: 494_032_768 },
    siblings: [{ rfilename: "model.safetensors", size: 988_000_000 }]
};

const config = {
    max_position_embeddings: 32_768,
    num_hidden_layers: 24,
    num_attention_heads: 14,
    num_key_value_heads: 2,
    hidden_size: 896
};

beforeEach(() => {
    resetHfCache();
    state.user = { id: "u1", isAdmin: false };
    state.hardware = machine(32, 12);
    state.updates = [];
    state.asked = [];
    state.answers = new Map();
});

describe("readFacts", () => {
    it("reads a GGUF repository's parameters, context and quantizations off the Hub's summary", () => {
        const read = facts.readFacts(ggufInfo)!;
        expect(read.paramsB).toBe(8.03);
        expect(read.contextLength).toBe(131_072);
        expect(read.format).toBe("gguf");
        expect(read.quants.map((entry) => entry.quant)).toEqual(["Q4_K_M", "Q8_0"]);
        expect(read.missing).toEqual({ params: null, context: null });
    });

    it("reads a full-weights repository's size off safetensors and its context off config.json", () => {
        const read = facts.readFacts(weightsInfo, config)!;
        expect(read.paramsB).toBe(0.49);
        expect(read.contextLength).toBe(32_768);
        expect(read.format).toBe("weights");
        expect(read.weightsBytes).toBe(988_000_000);
        expect(read.shape).toEqual({ layers: 24, kvHeads: 2, headDim: 64 });
    });

    it("reads a multimodal config's nested text model, and ignores an unbounded sentinel", () => {
        expect(facts.readConfig({ text_config: { max_position_embeddings: 8192 } }).context).toBe(
            8192
        );
        expect(facts.readConfig({ max_position_embeddings: 1e30 }).context).toBeNull();
        expect(facts.readConfig("not a config")).toEqual({ context: null, shape: null });
    });

    it("says why a figure is missing instead of guessing it", () => {
        const gated = facts.readFacts({ id: "example/Closed", gated: "manual", siblings: [] })!;
        expect(gated.contextLength).toBeNull();
        expect(gated.missing.context).toBe("gated");
        const silent = facts.readFacts({ id: "example/Quiet", siblings: [] })!;
        expect(silent.missing).toEqual({ params: "unpublished", context: "unpublished" });
    });

    it("keeps only valid repository ids, deduplicated, one page at most", () => {
        const many = Array.from({ length: 40 }, (_, index) => `owner/model-${index}`);
        expect(facts.factsIds("a/b, a/b,../x,bad")).toEqual(["a/b"]);
        expect(facts.factsIds(many.join(","))).toHaveLength(facts.FACTS_MAX_IDS);
        expect(facts.factsIds(null)).toEqual([]);
    });
});

describe("fitOn", () => {
    it("rates the recommended published file on the machine", () => {
        const fit = facts.fitOn(facts.readFacts(ggufInfo)!, machine(32, 12), 8192)!;
        expect(fit.build).toBe(false);
        expect(fit.quant).toBe("Q4_K_M");
        expect(fit.verdict).toBe("fits");
        expect(fit.tokensPerSecond).toBeGreaterThan(0);
        expect(fit.diskNeededBytes).toBe(Math.round(4.9 * GIB));
    });

    it("rates a 4-bit build of a full-weights model from its parameter count", () => {
        const fit = facts.fitOn(facts.readFacts(weightsInfo, config)!, machine(16, 0), 8192)!;
        expect(fit.build).toBe(true);
        expect(fit.quant).toBe(facts.BUILD_QUANT);
        expect(fit.memoryBytes).toBeGreaterThan(0);
    });

    it("has no figure when nothing sizes the model", () => {
        expect(
            facts.fitOn(
                facts.readFacts({ id: "example/Quiet", siblings: [] })!,
                machine(16, 0),
                8192
            )
        ).toBeNull();
    });
});

describe("modelFacts", () => {
    it("reads config.json only when the model info gave no context, and caches both for the day", async () => {
        state.answers.set(`${HUB}example/Tiny-8B-GGUF`, { status: 200, body: ggufInfo });
        state.answers.set(`${HUB}example/Tiny-0.5B`, { status: 200, body: weightsInfo });
        state.answers.set(`${RAW}example/Tiny-0.5B/resolve/main/config.json`, {
            status: 200,
            body: config
        });
        const ids = ["example/Tiny-8B-GGUF", "example/Tiny-0.5B"];
        const first = await modelFacts("u1", ids);
        expect((first.get("example/Tiny-0.5B") as facts.ModelFacts).contextLength).toBe(32_768);
        expect(state.asked.filter((address) => address.endsWith("config.json"))).toHaveLength(1);
        await modelFacts("u2", ids, undefined, Date.now() + 60 * 60_000);
        expect(state.asked).toHaveLength(3);
    });

    it("answers not-found for a repository the Hub does not have", async () => {
        const read = await modelFacts("u1", ["example/Missing"]);
        expect(read.get("example/Missing")).toBe("not-found");
    });
});

describe("GET /api/polar/marketplace/local?facts=", () => {
    const ask = (query: string) =>
        GET(new Request(`http://localhost/api/polar/marketplace/local?${query}`));

    it("answers each card's facts and its fit on every place, and backfills the catalog", async () => {
        state.answers.set(`${HUB}example/Tiny-8B-GGUF`, { status: 200, body: ggufInfo });
        const response = await ask("facts=example%2FTiny-8B-GGUF,example%2FMissing");
        expect(response.status).toBe(200);
        const body = (await response.json()) as {
            targets: { kind: string; id: string; measured: boolean }[];
            models: Record<
                string,
                {
                    facts: facts.ModelFacts | null;
                    refusal: string | null;
                    fits: Record<string, facts.TargetFit | null>;
                }
            >;
        };
        expect(body.targets).toEqual([
            expect.objectContaining({ kind: "computer", id: "c1", measured: true })
        ]);
        expect(body.models["example/Tiny-8B-GGUF"]!.facts!.contextLength).toBe(131_072);
        expect(body.models["example/Tiny-8B-GGUF"]!.fits["computer:c1"]!.verdict).toBe("fits");
        expect(body.models["example/Missing"]).toEqual({
            facts: null,
            refusal: "not-found",
            fits: {},
            measured: {}
        });
        expect(state.updates).toContainEqual(
            expect.objectContaining({
                where: { id: "huggingface:example/Tiny-8B-GGUF" },
                data: expect.objectContaining({ contextTokens: 131_072 })
            })
        );
    });

    it("gives no fit on a machine that has not reported its hardware", async () => {
        state.hardware = null;
        state.answers.set(`${HUB}example/Tiny-8B-GGUF`, { status: 200, body: ggufInfo });
        const body = (await (await ask("facts=example%2FTiny-8B-GGUF")).json()) as {
            targets: { measured: boolean }[];
            models: Record<string, { fits: Record<string, unknown> }>;
        };
        expect(body.targets[0]!.measured).toBe(false);
        expect(body.models["example/Tiny-8B-GGUF"]!.fits["computer:c1"]).toBeNull();
    });

    it("refuses a request that names no valid repository, and an anonymous caller", async () => {
        expect((await ask("facts=..%2Fetc")).status).toBe(400);
        state.user = null;
        expect((await ask("facts=example%2FTiny-8B-GGUF")).status).toBe(401);
    });
});
