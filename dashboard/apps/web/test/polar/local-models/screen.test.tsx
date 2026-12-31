// @vitest-environment jsdom
/**
 * The Local models screen: a person who may use the servers' models sees
 * them with what is loaded, its memory and speed, and picks a preset, with no
 * administrator's tabs; an administrator gets Downloads and Server, the
 * hand-picked models installed there (finding new ones is the marketplace's,
 * so there is no Discover tab), and is offered to turn on a model server where there is none. Every word
 * comes from the catalogs, in both languages.
 */

import type { ReactNode } from "react";
import { ToastProvider } from "@polaris/ui";
import { withMessages } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { LocalModelsScreen } from "@/lib/polar/local-models/screen";

const navigation = vi.hoisted(() => ({ params: null as URLSearchParams | null }));

vi.mock("next/navigation", () => ({ useSearchParams: () => navigation.params }));

vi.mock("@/app/(app)/polar/settings/local-models/access-actions", () => ({
    modelAccessAction: async () => null,
    setModelAccessAction: async () => ({})
}));
vi.mock("@/app/(app)/polar/settings/local-models/server-models", () => ({
    ServerModels: () => <div>staff picks list</div>
}));

import {
    PolarLocalModels,
    readSchemaText
} from "@/app/(app)/polar/settings/local-models/polar-local-models";

const ENGINE = "0190f1c2-7a3b-7c4d-8e5f-0a1b2c3d4e5f";

const MODEL = {
    tag: "hf.co/bartowski/Qwen3-8B-GGUF:Q4_K_M",
    sizeBytes: 5e9,
    quant: "Q4_K_M",
    family: "qwen3",
    parameterSize: "8.2B",
    modifiedAt: null,
    capabilities: ["completion", "tools"],
    trainedContext: 40960,
    setting: null,
    loaded: {
        sizeBytes: 6e9,
        vramBytes: 6e9,
        expiresAt: Date.now() + 10 * 60_000,
        contextLength: 16384
    },
    loading: false,
    stats: { ttftMs: 220, tokensPerSecond: 48.5, answers: 4, lastAt: Date.now() },
    estimate: null,
    ignored: []
};

function screenOf(admin: boolean, engine: "running" | "none" = "running"): LocalModelsScreen {
    return {
        admin,
        servers: [{ serverId: "local", name: null, engine }],
        serverId: "local",
        view:
            engine === "running"
                ? {
                      engineId: ENGINE,
                      running: true,
                      hardware: null,
                      models: [MODEL as never],
                      modelsBytes: 5e9,
                      engine: {
                          flashAttention: "auto",
                          kvCacheType: "f16",
                          maxLoaded: 0,
                          keepAliveMinutes: 5,
                          parallel: 1
                      }
                  }
                : null,
        downloads: [],
        presets: [
            {
                id: "p1",
                name: "Precise",
                inference: { temperature: 0.1 },
                systemPrompt: "",
                models: []
            }
        ]
    };
}

let answer: LocalModelsScreen;
const posted: unknown[] = [];

beforeEach(() => {
    posted.length = 0;
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: RequestInit) => {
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
    navigation.params = null;
    vi.unstubAllGlobals();
});

const wrap = (node: ReactNode, locale: "en-US" | "es-ES" = "en-US") =>
    withMessages(<ToastProvider>{node}</ToastProvider>, locale);

describe("the Local models screen", () => {
    it("shows a person the loaded model, its memory and speed, and no administrator's tabs", async () => {
        answer = screenOf(false);
        render(wrap(<PolarLocalModels />));
        await screen.findByText(MODEL.tag);
        expect(screen.getByText("Loaded")).toBeTruthy();
        expect(screen.getByText(/48.5 tokens\/s/)).toBeTruthy();
        expect(screen.getByText(/100% on the GPU/)).toBeTruthy();
        expect(screen.queryByText("Discover")).toBeNull();
        expect(screen.queryByText("Unload")).toBeNull();
        expect(screen.getByText("Presets")).toBeTruthy();
    });

    it("gives an administrator Downloads, Server and the installed picks, and Unload on a loaded model", async () => {
        answer = screenOf(true);
        render(wrap(<PolarLocalModels />));
        await screen.findByText(MODEL.tag);
        for (const tab of ["Downloads", "Server"]) expect(screen.getByText(tab)).toBeTruthy();
        expect(screen.queryByText("Discover")).toBeNull();
        expect(screen.getByText("staff picks list")).toBeTruthy();
        fireEvent.click(screen.getByText("Unload"));
        await waitFor(() =>
            expect(posted).toEqual([
                { server: "local", action: { kind: "unload", tag: MODEL.tag } }
            ])
        );
    });

    it("puts the model server and catalog in an Install tab for an administrator only", async () => {
        answer = screenOf(false);
        render(wrap(<PolarLocalModels />));
        await screen.findByText(MODEL.tag);
        expect(screen.queryByText("Install")).toBeNull();
        cleanup();
        answer = screenOf(true);
        render(wrap(<PolarLocalModels />));
        await screen.findByText(MODEL.tag);
        fireEvent.click(screen.getByText("Install"));
        expect(await screen.findByText("staff picks list")).toBeTruthy();
    });

    it("opens on the server and tab a link names, and ignores a tab it does not know", async () => {
        answer = screenOf(true);
        navigation.params = new URLSearchParams({ server: "host-b", tab: "install" });
        render(wrap(<PolarLocalModels />));
        await screen.findByText("staff picks list");
        expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe("/api/polar/local-models?server=host-b");
        expect(screen.getByRole("radio", { name: "Install" }).getAttribute("aria-checked")).toBe(
            "true"
        );
        cleanup();
        navigation.params = new URLSearchParams({ tab: "nope" });
        render(wrap(<PolarLocalModels />));
        await screen.findByText(MODEL.tag);
        expect(screen.getByRole("radio", { name: "Models" }).getAttribute("aria-checked")).toBe(
            "true"
        );
    });

    it("offers an administrator to turn on a model server where there is none", async () => {
        answer = screenOf(true, "none");
        render(wrap(<PolarLocalModels />));
        fireEvent.click(await screen.findByText("Turn on"));
        await waitFor(() =>
            expect(posted).toEqual([{ server: "local", action: { kind: "turn-on" } }])
        );
    });

    it("offers an administrator to restart a model server that stopped answering, and a person only the reason", async () => {
        const silent = (admin: boolean): LocalModelsScreen => {
            const base = screenOf(admin);
            return { ...base, view: { ...base.view!, running: false } };
        };
        answer = silent(true);
        render(wrap(<PolarLocalModels />));
        fireEvent.click(await screen.findByText("Restart model server"));
        await waitFor(() =>
            expect(posted).toEqual([{ server: "local", action: { kind: "restart" } }])
        );
        cleanup();
        answer = silent(false);
        render(wrap(<PolarLocalModels />));
        await screen.findByText("The model server is not answering");
        expect(screen.queryByText("Restart model server")).toBeNull();
    });

    it("draws in Spanish", async () => {
        answer = screenOf(true);
        render(wrap(<PolarLocalModels />, "es-ES"));
        await screen.findByText(MODEL.tag);
        expect(screen.getByText("Descargas")).toBeTruthy();
        expect(screen.getByText("Cargado")).toBeTruthy();
    });
});

describe("readSchemaText", () => {
    it("reads empty as none, a schema as itself, and anything else as invalid", () => {
        expect(readSchemaText("  ")).toEqual({ ok: true, value: undefined });
        expect(readSchemaText('{"type":"object"}')).toEqual({
            ok: true,
            value: { type: "object" }
        });
        expect(readSchemaText("{nope")).toEqual({ ok: false });
        expect(readSchemaText('{"name":"x"}')).toEqual({ ok: false });
    });
});
