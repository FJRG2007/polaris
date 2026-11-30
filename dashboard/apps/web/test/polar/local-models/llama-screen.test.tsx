// @vitest-environment jsdom
/**
 * llama.cpp on the Local models screen: the engine each model runs on, what
 * its runner is doing in words (never a log line), its own speed and how
 * often its draft model guesses right, and the settings dialog where the
 * engine is picked - offered only for a model llama.cpp can read - with the
 * draft models the pairing rule allows.
 */

import type { ReactNode } from "react";
import { ToastProvider } from "@polaris/ui";
import { withMessages } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { LocalModelsScreen } from "@/lib/polar/local-models/screen";
import type { ModelRow, RunnerView } from "@/lib/polar/local-models/runtime";

vi.mock("@/app/(app)/apps/servers/server-models", () => ({ ServerModels: () => <div>staff picks list</div> }));

import { PolarLocalModels } from "@/app/(app)/polar/settings/local-models/polar-local-models";

const ENGINE = "0190f1c2-7a3b-7c4d-8e5f-0a1b2c3d4e5f";
const TAG = "hf.co/bartowski/Qwen2.5-7B-Instruct-GGUF:Q4_K_M";
const DRAFT = "hf.co/bartowski/Qwen2.5-0.5B-Instruct-GGUF:Q8_0";
const OTHER = "hf.co/unsloth/Llama-3.2-1B-Instruct-GGUF:Q4_K_M";

const RUNNER: RunnerView = {
    state: "ready",
    code: null,
    draftTag: DRAFT,
    cuda: true,
    acceptance: 0.62,
    draftedTokens: 300,
    predictedPerSecond: 71.4,
    promptPerSecond: 900,
    args: ["--model", "/ollama/models/blobs/sha256-x", "--spec-type", "draft-simple"]
};

const model = (over: Partial<ModelRow>): ModelRow => ({
    tag: TAG,
    sizeBytes: 4.7e9,
    quant: "Q4_K_M",
    family: "qwen2",
    parameterSize: "7.6B",
    modifiedAt: null,
    capabilities: ["completion"],
    trainedContext: 32_768,
    setting: null,
    loaded: null,
    loading: false,
    stats: { ttftMs: null, tokensPerSecond: null, answers: 0, lastAt: null },
    estimate: null,
    ignored: [],
    engine: "ollama",
    llamaReady: true,
    runner: null,
    drafts: [
        { tag: DRAFT, verdict: { ok: true, warning: null } },
        { tag: OTHER, verdict: { ok: false, reason: "architecture" } }
    ],
    ...over
});

function screenOf(models: ModelRow[]): LocalModelsScreen {
    return {
        admin: true,
        servers: [{ serverId: "local", name: null, engine: "running" }],
        serverId: "local",
        view: {
            engineId: ENGINE,
            running: true,
            hardware: null,
            models,
            modelsBytes: 5e9,
            engine: { flashAttention: "auto", kvCacheType: "f16", maxLoaded: 0, keepAliveMinutes: 5, parallel: 1 },
            llamaCardUnused: false
        },
        downloads: [],
        presets: []
    };
}

let answer: LocalModelsScreen;
const posted: unknown[] = [];

beforeEach(() => {
    posted.length = 0;
    vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init?: RequestInit) => {
            if (init?.method === "POST") {
                posted.push(JSON.parse(String(init.body)));
                return new Response("{}");
            }
            return Response.json(answer);
        })
    );
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

const wrap = (node: ReactNode, locale: "en-US" | "es-ES" = "en-US") => withMessages(<ToastProvider>{node}</ToastProvider>, locale);

describe("a model llama.cpp runs", () => {
    it("shows its engine, where it runs, its own speed, its draft and how often the draft is accepted", async () => {
        answer = screenOf([model({ engine: "llamacpp", runner: RUNNER, loaded: { sizeBytes: 4.7e9, vramBytes: 0, expiresAt: null, contextLength: 8192 } })]);
        render(wrap(<PolarLocalModels />));
        await screen.findByText(TAG);
        expect(screen.getByText("llama.cpp")).toBeTruthy();
        expect(screen.getByText("Running")).toBeTruthy();
        expect(screen.getByText("On the graphics card")).toBeTruthy();
        expect(screen.getByText(/Writes 71.4 tokens\/s/)).toBeTruthy();
        expect(screen.getByText(`Drafts with ${DRAFT}`)).toBeTruthy();
        expect(screen.getByText("62% of drafted tokens accepted")).toBeTruthy();
        fireEvent.click(screen.getByText("Unload"));
        await waitFor(() => expect(posted).toEqual([{ server: "local", action: { kind: "unload", tag: TAG } }]));
    });

    it("says why its runner stopped in words, and offers to load it again", async () => {
        answer = screenOf([model({ engine: "llamacpp", runner: { ...RUNNER, state: "failed", code: "memory", acceptance: null, predictedPerSecond: null } })]);
        render(wrap(<PolarLocalModels />));
        await screen.findByText(TAG);
        expect(screen.getByText("Stopped")).toBeTruthy();
        expect(screen.getByText(/not enough memory to load it/)).toBeTruthy();
        fireEvent.click(screen.getByText("Load"));
        await waitFor(() => expect(posted).toEqual([{ server: "local", action: { kind: "load", tag: TAG } }]));
    });

    it("draws in Spanish", async () => {
        answer = screenOf([model({ engine: "llamacpp", runner: { ...RUNNER, state: "loading" } })]);
        render(wrap(<PolarLocalModels />, "es-ES"));
        await screen.findByText(TAG);
        expect(screen.getByText("Leyendo modelo")).toBeTruthy();
        expect(screen.getByText("En la tarjeta gráfica")).toBeTruthy();
    });
});

describe("the settings dialog", () => {
    it("moves a Hub model to llama.cpp and saves the engine with its settings", async () => {
        answer = screenOf([model({})]);
        render(wrap(<PolarLocalModels />));
        await screen.findByText(TAG);
        fireEvent.click(screen.getByText("Settings"));
        fireEvent.click(await screen.findByRole("radio", { name: "llama.cpp" }));
        expect(screen.getByText(/runs this model in a server of its own/)).toBeTruthy();
        fireEvent.click(screen.getByText("Apply"));
        await waitFor(() => expect(posted).toHaveLength(1));
        expect(posted[0]).toMatchObject({ server: "local", action: { kind: "settings", tag: TAG, setting: { engine: "llamacpp" } } });
    });

    it("holds llama.cpp off for a model it cannot read, and says why", async () => {
        answer = screenOf([model({ tag: "qwen3:8b", llamaReady: false, drafts: [] })]);
        render(wrap(<PolarLocalModels />));
        await screen.findByText("qwen3:8b");
        fireEvent.click(screen.getByText("Settings"));
        const option = await screen.findByRole("radio", { name: "llama.cpp" });
        expect((option as HTMLButtonElement).disabled).toBe(true);
        expect(screen.getByText(/Only models downloaded from Hugging Face can run on llama.cpp/)).toBeTruthy();
        // Ollama has no speculative decoding: said, not hidden.
        expect(screen.getByText(/Ollama has no speculative decoding/)).toBeTruthy();
    });
});
