/**
 * A model on the deployment's model servers is a model like any other: the
 * gateway (`/v1`) lists it and routes `server-models/<engine>:<tag>` to it
 * for whoever `polar.servers` lets in, and every answer it gives - Chat, Code
 * or the gateway - names the model's profile, carries the person's preset and
 * the model's system prompt, and is timed on its way back. The picker hides
 * what an administrator hid and what is offered only while loaded.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ENGINE = "0190f1c2-7a3b-7c4d-8e5f-0a1b2c3d4e5f";
const HF_TAG = "hf.co/bartowski/Qwen3-8B-GGUF:Q4_K_M";

const state = vi.hoisted(() => ({
    settings: [] as Record<string, unknown>[],
    sent: [] as { path: string; body: Record<string, unknown> | null }[],
    answer: "" as string,
    ps: { models: [] as unknown[] },
    show: { capabilities: ["completion", "vision"], model_info: { "general.architecture": "qwen3", "qwen3.context_length": 40960 } } as Record<string, unknown>
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        polarServerModelSetting: {
            findMany: vi.fn(async (args: { where: { engineId: string } }) => state.settings.filter((row) => row.engineId === args.where.engineId))
        }
    }
}));

vi.mock("@/lib/polar/server-models/transport", () => ({
    engineFetch: () => async (input: string | URL | Request, init?: RequestInit) => {
        const path = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://engine").pathname;
        const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
        state.sent.push({ path, body });
        if (path === "/api/ps") return Response.json(state.ps);
        if (path === "/api/show") return Response.json(state.show);
        if (path === "/api/generate") return Response.json({ done: true });
        return new Response(state.answer, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
}));

vi.mock("@/lib/polar/server-models/service", () => ({
    engineOn: vi.fn(async () => null),
    listEngines: vi.fn(async () => []),
    serverHardwareOf: vi.fn(async () => null),
    serverModelEntries: vi.fn(async () => [{ engine: { id: ENGINE, ownerId: "admin", status: "running", serverId: "local", serverName: "Box" }, tags: [HF_TAG, "qwen3:8b", "nomic-embed-text:latest"] }])
}));

import * as runtime from "@/lib/polar/local-models/runtime";
import * as rows from "@/lib/polar/server-models/rows";
import { routeFor } from "@/lib/polar/compat/route-model";
import { POLAR_ROUTING_DEFAULTS } from "@/lib/polar/routing";

const SETTING = {
    engineId: ENGINE,
    tag: HF_TAG,
    offered: true,
    loadOnDemand: true,
    idleMinutes: 0,
    load: { contextLength: 16_384 },
    inference: {},
    systemPrompt: "You run on our own server.",
    profileTag: "polaris/hf-bartowski-qwen3-8b-gguf-q4_k_m:0123456789ab"
};

beforeEach(() => {
    runtime.resetRuntimeState();
    state.settings = [];
    state.sent = [];
    state.ps = { models: [] };
    state.answer = 'data: {"choices":[{"delta":{"content":"Hola"}}]}\n\ndata: {"choices":[],"usage":{"completion_tokens":3}}\n\ndata: [DONE]\n\n';
});

describe("ids of Hub models and profiles", () => {
    it("round-trips a Hub model through the picker id and keeps profiles out", () => {
        const id = rows.serverModelId({ engineId: ENGINE, tag: HF_TAG });
        expect(rows.readServerModelId(id)).toEqual({ engineId: ENGINE, tag: HF_TAG });
        expect(rows.readServerModelId(`${ENGINE}:polaris/x:abc`)).toBeNull();
        expect(rows.readTags({ models: [{ name: HF_TAG }, { name: "polaris/x:abc" }, { name: "qwen3:8b" }] })).toEqual([HF_TAG, "qwen3:8b"]);
    });
});

describe("the gateway", () => {
    const provider = rows.serverModelsProvider([{ engine: { id: ENGINE, serverName: "Box" }, tags: [HF_TAG] }], "Your servers")!;

    it("routes server-models/<engine>:<tag> straight to that model", () => {
        const id = `${rows.SERVER_MODELS_PROVIDER}/${rows.serverModelId({ engineId: ENGINE, tag: HF_TAG })}`;
        const route = routeFor(id, POLAR_ROUTING_DEFAULTS, [provider]);
        expect(route).toMatchObject({ via: "direct", choice: { provider: "server-models", model: `${ENGINE}:${HF_TAG}` } });
    });

    it("lists every running model server's models with what is known of each", async () => {
        const entries = await runtime.pickerEntries();
        expect(entries).toHaveLength(1);
        expect(Object.keys(entries[0]!.info)).toEqual([HF_TAG, "qwen3:8b", "nomic-embed-text:latest"]);
        const listed = rows.serverModelsProvider(entries, "Your servers");
        expect(listed?.models.map((model) => model.model)).toContain(`${ENGINE}:${HF_TAG}`);
    });
});

describe("the picker", () => {
    it("hides embedding models, what an administrator hid, and what loads only on demand while it is not loaded", async () => {
        state.settings = [
            { ...SETTING, tag: "qwen3:8b", offered: false, profileTag: null },
            { ...SETTING, loadOnDemand: false }
        ];
        // `/api/show` is read behind the first answer: ask once to learn it.
        await runtime.pickerInfo(ENGINE, [HF_TAG, "nomic-embed-text:latest"]);
        state.show = { capabilities: ["embedding"], model_info: {} };
        await runtime.pickerInfo(ENGINE, ["nomic-embed-text:latest"]);
        await new Promise((resolve) => setTimeout(resolve, 0));
        const info = await runtime.pickerInfo(ENGINE, [HF_TAG, "qwen3:8b", "nomic-embed-text:latest"]);
        expect(info["qwen3:8b"]!.hidden).toBe(true);
        expect(info[HF_TAG]!.hidden).toBe(true);
        expect(info[HF_TAG]!.contextTokens).toBe(16_384);
        const provider = rows.serverModelsProvider([{ engine: { id: ENGINE, serverName: "Box" }, tags: [HF_TAG, "qwen3:8b"], info }], "x");
        expect(provider).toBeNull();
    });

    it("offers a load-on-demand-off model while it is loaded, under its profile's name", async () => {
        state.settings = [{ ...SETTING, loadOnDemand: false }];
        state.ps = { models: [{ name: SETTING.profileTag, size: 6e9, size_vram: 6e9, expires_at: "2026-11-30T12:10:00Z" }] };
        const info = await runtime.pickerInfo(ENGINE, [HF_TAG]);
        expect(info[HF_TAG]!.hidden).toBeUndefined();
    });
});

describe("an answer", () => {
    it("names the profile, lays the preset and both system prompts over the request, and passes the stream through", async () => {
        state.settings = [SETTING];
        const send = runtime.answerFetch(ENGINE, HF_TAG, async () => ({ inference: { temperature: 0.1, topK: 5 }, systemPrompt: "Answer briefly." }));
        const response = await send("http://engine/v1/chat/completions", {
            method: "POST",
            body: JSON.stringify({ model: HF_TAG, stream: true, messages: [{ role: "system", content: "You are Polar." }, { role: "user", content: "hi" }] })
        });
        expect(await response.text()).toBe(state.answer);
        const sent = state.sent.find((entry) => entry.path === "/v1/chat/completions")!.body!;
        expect(sent.model).toBe(SETTING.profileTag);
        expect(sent.temperature).toBe(0.1);
        expect(sent).not.toHaveProperty("top_k");
        expect(sent.stream_options).toEqual({ include_usage: true });
        expect((sent.messages as { content: string }[])[0]!.content).toBe("You run on our own server.\n\nAnswer briefly.\n\nYou are Polar.");
    });

    it("answers with the bare model and nothing laid over when nothing is set", async () => {
        const send = runtime.answerFetch(ENGINE, "qwen3:8b", async () => null);
        await (await send("http://engine/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "qwen3:8b", stream: false, messages: [] }) })).text();
        const sent = state.sent.find((entry) => entry.path === "/v1/chat/completions")!.body!;
        expect(sent).toEqual({ model: "qwen3:8b", stream: false, messages: [] });
    });

    it("passes every other request as it is", async () => {
        const send = runtime.answerFetch(ENGINE, "qwen3:8b", async () => {
            throw new Error("never asked");
        });
        await send("http://engine/v1/models");
        expect(state.sent.map((entry) => entry.path)).toEqual(["/v1/models"]);
    });

    it("a preset that cannot be read never fails the answer", async () => {
        const send = runtime.answerFetch(ENGINE, "qwen3:8b", async () => {
            throw new Error("database down");
        });
        const response = await send("http://engine/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "qwen3:8b", messages: [] }) });
        expect(response.ok).toBe(true);
    });
});

describe("baseOf", () => {
    it("maps a loaded profile back to its model", () => {
        expect(runtime.baseOf(SETTING.profileTag, [SETTING])).toBe(HF_TAG);
        expect(runtime.baseOf("qwen3:8b", [SETTING])).toBe("qwen3:8b");
    });

    it("reads Ollama's lists, profiles apart", () => {
        expect(
            runtime.readInstalled({
                models: [
                    { name: HF_TAG, size: 5e9, details: { quantization_level: "Q4_K_M", family: "qwen3", parameter_size: "8.2B" } },
                    { name: SETTING.profileTag, size: 5e9 },
                    { name: "Bad Name", size: 1 }
                ]
            })
        ).toEqual({
            models: [{ tag: HF_TAG, sizeBytes: 5e9, modifiedAt: null, quant: "Q4_K_M", family: "qwen3", parameterSize: "8.2B" }],
            profiles: [SETTING.profileTag]
        });
        expect(runtime.readLoaded({ models: [{ name: HF_TAG, size: 6, size_vram: 3, expires_at: "2026-11-30T12:10:00Z", context_length: 8192 }] }, Date.parse("2026-11-30T12:00:00Z"))).toEqual([
            { name: HF_TAG, sizeBytes: 6, vramBytes: 3, expiresAt: Date.parse("2026-11-30T12:10:00Z"), contextLength: 8192 }
        ]);
    });
});
