/**
 * A model's settings applied on its server: clamped to the model and the
 * server, the profile created before the row names it, the profile they
 * replace deleted, nothing saved when the server does not answer; a load
 * refused when it cannot fit at all; an unload under every name the model is
 * loaded as; the idle time enforced after an answer.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ENGINE = "0190f1c2-7a3b-7c4d-8e5f-0a1b2c3d4e5f";
const GIB = 1024 ** 3;

const state = vi.hoisted(() => ({
    calls: [] as { path: string; body: Record<string, unknown> | null }[],
    failCreate: false,
    tags: [] as unknown[],
    ps: [] as unknown[],
    existing: null as { profileTag: string | null } | null,
    upserts: [] as Record<string, unknown>[],
    settings: [] as Record<string, unknown>[],
    hardware: null as Record<string, unknown> | null
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        polarServerModelSetting: {
            findUnique: vi.fn(async () => state.existing),
            findMany: vi.fn(async (args: { where: { engineId: string }; take: number }) => {
                expect(args.where.engineId).toBe(ENGINE);
                expect(args.take).toBeLessThanOrEqual(1000);
                return state.settings;
            }),
            upsert: vi.fn(async (args: { create: Record<string, unknown> }) => {
                state.upserts.push(args.create);
                return {};
            }),
            deleteMany: vi.fn(async () => ({ count: 1 }))
        },
        polarModelDownload: { deleteMany: vi.fn(async () => ({ count: 0 })) },
        installedApp: { findUnique: vi.fn(async () => ({ applicationId: null })) },
        envVar: { findMany: vi.fn(async () => []) }
    }
}));

vi.mock("@/lib/polar/server-models/transport", () => ({
    engineFetch: () => async (input: string, init?: RequestInit) => {
        const path = new URL(input).pathname;
        state.calls.push({ path, body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null });
        if (path === "/api/tags") return Response.json({ models: state.tags });
        if (path === "/api/ps") return Response.json({ models: state.ps });
        if (path === "/api/show") {
            return Response.json({
                capabilities: ["completion"],
                model_info: { "general.architecture": "llama", "llama.block_count": 32, "llama.attention.head_count": 32, "llama.attention.head_count_kv": 8, "llama.embedding_length": 4096, "llama.context_length": 32768 }
            });
        }
        if (path === "/api/create" && state.failCreate) return new Response("no", { status: 500 });
        return Response.json({});
    }
}));

vi.mock("@/lib/polar/server-models/service", () => ({
    engineOn: vi.fn(async () => ({ id: ENGINE, ownerId: "admin", status: "running", serverId: "local", serverName: "Box" })),
    listEngines: vi.fn(async () => []),
    serverHardwareOf: vi.fn(async () => state.hardware)
}));

import * as runtime from "@/lib/polar/local-models/runtime";

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
const SETTING = { offered: true, loadOnDemand: true, idleMinutes: 0, inference: {}, systemPrompt: "" };

beforeEach(() => {
    runtime.resetRuntimeState();
    state.calls = [];
    state.failCreate = false;
    state.tags = [{ name: "llama3.1:8b", size: 4.9e9 }];
    state.ps = [];
    state.existing = null;
    state.upserts = [];
    state.settings = [];
    state.hardware = { cpu: { model: "", cores: 1 }, ramBytes: 16 * GIB, gpus: [{ vendor: "nvidia", name: "GPU", vramBytes: 8 * GIB, unified: false }] };
});

describe("saveModelSetting", () => {
    it("clamps to the model, creates the profile first, then saves the row naming it and deletes the old one", async () => {
        state.existing = { profileTag: "polaris/llama3.1-8b:000000000000" };
        const saved = await runtime.saveModelSetting("admin", "local", "llama3.1:8b", { ...SETTING, load: { contextLength: 131_072, gpuLayers: 99, useMlock: true }, inference: { temperature: 0.2 } });
        expect(saved).toMatchObject({ ignored: ["useMlock"] });
        expect(typeof saved !== "string" && saved.notes).toEqual(expect.arrayContaining(["context-trained", "layers"]));
        const paths = state.calls.map((call) => call.path);
        expect(paths.indexOf("/api/create")).toBeGreaterThan(-1);
        const create = state.calls.find((call) => call.path === "/api/create")!.body!;
        expect(create).toMatchObject({ from: "llama3.1:8b", stream: false, parameters: { num_gpu: 33, temperature: 0.2 } });
        expect((create.parameters as { num_ctx: number }).num_ctx).toBeLessThanOrEqual(32_768);
        expect(state.upserts[0]).toMatchObject({ engineId: ENGINE, tag: "llama3.1:8b", profileTag: create.model, updatedById: "admin" });
        expect(state.calls.at(-1)).toEqual({ path: "/api/delete", body: { model: "polaris/llama3.1-8b:000000000000" } });
    });

    it("saves nothing when the server does not take the profile", async () => {
        state.failCreate = true;
        expect(await runtime.saveModelSetting("admin", "local", "llama3.1:8b", { ...SETTING, load: { contextLength: 8192 } })).toBe("unreachable");
        expect(state.upserts).toEqual([]);
    });

    it("refuses a model the server does not have, and a profile's own name", async () => {
        expect(await runtime.saveModelSetting("admin", "local", "qwen3:8b", { ...SETTING, load: {} })).toBe("unknown-model");
        expect(await runtime.saveModelSetting("admin", "local", "polaris/x:abc", { ...SETTING, load: {} })).toBe("unknown-model");
    });

    it("needs no profile when nothing is set, and names none", async () => {
        await runtime.saveModelSetting("admin", "local", "llama3.1:8b", { ...SETTING, load: {} });
        expect(state.calls.some((call) => call.path === "/api/create")).toBe(false);
        expect(state.upserts[0]).toMatchObject({ profileTag: null });
    });
});

describe("loading and unloading", () => {
    it("refuses a load that cannot fit at all", async () => {
        state.tags = [{ name: "llama3.1:70b", size: 40 * GIB }];
        state.hardware = { cpu: { model: "", cores: 1 }, ramBytes: 16 * GIB, gpus: [] };
        expect(await runtime.loadModel("local", "llama3.1:70b")).toBe("too-large");
        expect(state.calls.some((call) => call.path === "/api/generate")).toBe(false);
    });

    it("loads under the model's profile with its idle time", async () => {
        state.settings = [{ tag: "llama3.1:8b", ...SETTING, idleMinutes: 15, load: { contextLength: 8192 }, profileTag: "polaris/llama3.1-8b:abcdefabcdef" }];
        expect(await runtime.loadModel("local", "llama3.1:8b")).toBeNull();
        await settle();
        expect(state.calls.find((call) => call.path === "/api/generate")!.body).toEqual({ model: "polaris/llama3.1-8b:abcdefabcdef", prompt: "", stream: false, keep_alive: "15m" });
    });

    it("unloads every name the model is loaded under", async () => {
        state.settings = [{ tag: "llama3.1:8b", ...SETTING, load: {}, profileTag: "polaris/llama3.1-8b:abcdefabcdef" }];
        state.ps = [{ name: "polaris/llama3.1-8b:abcdefabcdef" }, { name: "llama3.1:8b" }, { name: "qwen3:8b" }];
        await runtime.unloadModel("local", "llama3.1:8b");
        const unloads = state.calls.filter((call) => call.path === "/api/generate").map((call) => call.body);
        expect(unloads).toEqual([
            { model: "polaris/llama3.1-8b:abcdefabcdef", prompt: "", stream: false, keep_alive: 0 },
            { model: "llama3.1:8b", prompt: "", stream: false, keep_alive: 0 }
        ]);
    });
});

describe("the idle time", () => {
    it("unloads a model unused past its idle time when the sweep runs", async () => {
        state.settings = [{ tag: "llama3.1:8b", ...SETTING, idleMinutes: 5, load: {}, profileTag: null }];
        state.ps = [{ name: "llama3.1:8b", expires_at: new Date(Date.now() + 60 * 60_000).toISOString() }];
        runtime.markUsed(ENGINE, "llama3.1:8b", Date.now() - 6 * 60_000);
        await runtime.sweepKeepAlive(ENGINE);
        expect(state.calls.find((call) => call.path === "/api/generate")!.body).toMatchObject({ model: "llama3.1:8b", keep_alive: 0 });
    });

    it("runs at most every few seconds per server", async () => {
        const now = Date.now();
        await runtime.sweepKeepAlive(ENGINE, now);
        const reads = state.calls.length;
        await runtime.sweepKeepAlive(ENGINE, now + 1000);
        expect(state.calls.length).toBe(reads);
    });
});
