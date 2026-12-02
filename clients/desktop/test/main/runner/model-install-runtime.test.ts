import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import * as install from "@/main/runner/model-install";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";

const GIB = 1024 ** 3;
const REQUEST = "7d4f7a52-8a9c-4f0e-9b7d-2c5e6f1a3b4c";
const HW = { cpu: { model: "CPU", cores: 8 }, ramBytes: 32 * GIB, gpus: [{ vendor: "amd" as const, name: "RX 7900", vramBytes: 24 * GIB, unified: false }] };
const HF = "hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M";
const DIGEST = `sha256:${"a".repeat(64)}`;
const PROJECTOR = `sha256:${"b".repeat(64)}`;

const frame = (action: object) => ({ v: 1, type: "local.install" as const, requestId: REQUEST, action }) as never;
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

function rig() {
    const root = mkdtempSync(join(tmpdir(), "polaris-llama-"));
    const models = join(root, "models");
    const manifests = join(models, "manifests", "hf.co", "unsloth", "Qwen3-8B-GGUF");
    mkdirSync(manifests, { recursive: true });
    mkdirSync(join(models, "blobs"), { recursive: true });
    const layers = [
        { mediaType: "application/vnd.ollama.image.model", digest: DIGEST },
        { mediaType: "application/vnd.ollama.image.projector", digest: PROJECTOR }
    ];
    writeFileSync(join(manifests, "Q4_K_M"), JSON.stringify({ layers }));
    writeFileSync(join(models, "blobs", `sha256-${"a".repeat(64)}`), "");
    writeFileSync(join(models, "blobs", `sha256-${"b".repeat(64)}`), "");
    let healthy = false;
    const calls: { url: string; body?: string; }[] = [];
    const served: { file: string; args: readonly string[]; }[] = [];
    const installed: string[] = [];
    const deps: install.InstallDeps = {
        platform: "linux",
        arch: "x64",
        toolRoot: join(root, "toolchain"),
        modelsDir: models,
        ownModelsDir: join(root, "own"),
        fetch: (async (url: string, init?: RequestInit) => {
            calls.push({ url: String(url), ...(typeof init?.body === "string" ? { body: init.body } : {}) });
            if (String(url).endsWith("/health")) return new Response("{}", { status: healthy ? 200 : 503 });
            if (String(url).endsWith("/api/ps")) return new Response(JSON.stringify({ models: [{ name: "qwen3:8b", size: 5, size_vram: 5, expires_at: "2026-12-02T10:00:00Z" }] }));
            return new Response("{}", { status: 200 });
        }) as typeof fetch,
        install: async (item) => {
            installed.push(item.url);
            const dir = join(root, "toolchain", "llama-server", item.version);
            mkdirSync(dir, { recursive: true });
            writeFileSync(join(dir, "llama-server"), "");
            writeFileSync(join(dir, ".polaris-ready"), `${item.version}\n`);
            return { ok: true };
        },
        serve: (file, args) => {
            served.push({ file, args });
            healthy = true;
            return { kill: () => undefined, exited: new Promise<number>(() => undefined) };
        },
        hardware: async () => HW,
        freeDisk: async () => 500 * GIB,
        changed: () => undefined,
        sleep: async () => undefined
    };
    return { installer: new install.LocalInstaller(deps), calls, served, installed };
}

describe("local runtime", () => {
    it("installs llama-server for the card, and runs the GGUF Ollama pulled with the kept settings", async () => {
        const { installer, served, installed, calls } = rig();
        installer.handle(frame({ kind: "settings", tag: HF, settings: { engine: "llamacpp", contextLength: 16_384, kvCacheType: "q8_0", flashAttention: "on" } }));
        await settle();
        installer.handle(frame({ kind: "load", tag: HF }));
        await settle();
        expect(installed).toEqual(["https://github.com/ggml-org/llama.cpp/releases/download/b12927/llama-b12927-bin-ubuntu-vulkan-x64.tar.gz"]);
        expect(served).toHaveLength(1);
        const args = served[0]!.args;
        expect(args.slice(0, 4)).toEqual(["--host", "127.0.0.1", "--port", "8080"]);
        expect(args[args.indexOf("--model") + 1]).toMatch(/blobs[\\/]sha256-a{64}$/);
        expect(args[args.indexOf("--mmproj") + 1]).toMatch(/blobs[\\/]sha256-b{64}$/);
        expect(args[args.indexOf("--ctx-size") + 1]).toBe("16384");
        expect(args[args.indexOf("--cache-type-v") + 1]).toBe("q8_0");
        expect(args[args.indexOf("--alias") + 1]).toBe(HF);
        // Ollama was asked to let go of its copy first.
        expect(calls.some((call) => call.url.endsWith("/api/generate") && call.body?.includes("\"keep_alive\":0"))).toBe(true);
        expect(installer.tasks().find((task) => task.kind === "load")).toEqual({ kind: "load", engine: "llamacpp", tag: HF, step: "done" });
        expect(installer.loaded()[0]).toEqual({ engine: "llamacpp", tag: HF });
        expect(installer.runtimes()).toEqual([{ engine: "llamacpp", version: "b12927-vulkan", running: true }]);
        // Neither a load nor llama.cpp's jobs reach an older server.
        expect(installer.jobs()).toEqual([]);
        expect(await installer.settings()).toEqual([{ tag: HF, settings: { engine: "llamacpp", contextLength: 16_384, kvCacheType: "q8_0", flashAttention: "on" } }]);
    });

    it("loads and unloads on Ollama with keep_alive", async () => {
        const { installer, calls } = rig();
        installer.handle(frame({ kind: "settings", tag: "qwen3:8b", settings: { keepAliveMinutes: -1, contextLength: 8192 } }));
        await settle();
        installer.handle(frame({ kind: "load", tag: "qwen3:8b" }));
        await settle();
        const load = calls.find((call) => call.url.endsWith("/api/generate"));
        expect(JSON.parse(load!.body!)).toEqual({ model: "qwen3:8b", keep_alive: -1, options: { num_ctx: 8192 }, stream: false });
        expect(installer.loaded()).toEqual([{ engine: "ollama", tag: "qwen3:8b", sizeBytes: 5, vramBytes: 5, until: "2026-12-02T10:00:00Z" }]);
        installer.handle(frame({ kind: "unload", tag: "qwen3:8b" }));
        await settle();
        expect(calls.filter((call) => call.url.endsWith("/api/generate")).at(-1)?.body).toContain("\"keep_alive\":0");
    });

    it("says a model was not pulled instead of starting llama-server on nothing", async () => {
        const { installer, served } = rig();
        installer.handle(frame({ kind: "settings", tag: "qwen3:8b", settings: { engine: "llamacpp" } }));
        await settle();
        installer.handle(frame({ kind: "load", tag: "qwen3:8b" }));
        await settle();
        expect(served).toEqual([]);
        expect(installer.tasks().at(-1)).toEqual({ kind: "load", engine: "llamacpp", tag: "qwen3:8b", step: "failed", code: "not-found" });
    });

    it("reports a Hub pull and a load in tasks only", () => {
        const tasks = [
            { kind: "pull" as const, tag: HF, step: "pull" as const },
            { kind: "pull" as const, tag: "qwen3:8b", step: "pull" as const },
            { kind: "runtime" as const, engine: "llamacpp" as const, step: "download" as const },
            { kind: "load" as const, engine: "ollama" as const, tag: "qwen3:8b", step: "failed" as const, code: "memory" as const }
        ];
        expect(install.legacyJobs(tasks)).toEqual([{ kind: "pull", tag: "qwen3:8b", step: "pull" }]);
    });

    it("finds manifests and blobs only by the names Ollama gives them", () => {
        expect(install.manifestPath("qwen3:8b")).toEqual(["manifests", "registry.ollama.ai", "library", "qwen3", "8b"]);
        expect(install.manifestPath("me/tiny:q4")).toEqual(["manifests", "registry.ollama.ai", "me", "tiny", "q4"]);
        expect(install.manifestPath(HF)).toEqual(["manifests", "hf.co", "unsloth", "Qwen3-8B-GGUF", "Q4_K_M"]);
        expect(install.manifestPath("../../etc:passwd")).toBeNull();
        expect(install.ggufOfManifest({ layers: [{ mediaType: "application/vnd.ollama.image.model", digest: "sha256:../../x" }] })).toBeNull();
        expect(install.keepAliveOf({})).toBe("5m");
        expect(install.keepAliveOf({ keepAliveMinutes: 30 })).toBe("30m");
        expect(install.loadFailure(500, "cudaMalloc failed: out of memory")).toBe("memory");
    });
});
