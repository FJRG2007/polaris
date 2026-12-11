import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import * as install from "@/main/runner/model-install";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";

const GIB = 1024 ** 3;
const REQUEST = "7d4f7a52-8a9c-4f0e-9b7d-2c5e6f1a3b4c";
const HW = { cpu: { model: "CPU", cores: 8 }, ramBytes: 32 * GIB, gpus: [] };

function ndjson(lines: object[]): Response {
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            for (const line of lines) controller.enqueue(new TextEncoder().encode(`${JSON.stringify(line)}\n`));
            controller.close();
        }
    });
    return new Response(body, { status: 200 });
}

const PULLED = [{ status: "pulling manifest" }, { status: "pulling a", digest: "sha256:a", total: 100, completed: 100 }, { status: "success" }];

function rig(options: { answering?: boolean; free?: number | null; pull?: object[]; installOk?: boolean; } = {}) {
    const root = mkdtempSync(join(tmpdir(), "polaris-models-"));
    let up = options.answering ?? true;
    const calls: { url: string; body?: string; }[] = [];
    const installed: string[] = [];
    let served = 0;
    let env: Record<string, string> = {};
    const deps: install.InstallDeps = {
        platform: "linux",
        arch: "x64",
        toolRoot: join(root, "toolchain"),
        modelsDir: join(root, "models"),
        fetch: (async (url: string, init?: RequestInit) => {
            calls.push({ url: String(url), ...(typeof init?.body === "string" ? { body: init.body } : {}) });
            if (!up) throw new TypeError("connect ECONNREFUSED");
            if (String(url).endsWith("/api/pull")) return ndjson(options.pull ?? PULLED);
            return new Response("{}", { status: 200 });
        }) as typeof fetch,
        install: async (item) => {
            installed.push(item.url);
            if (options.installOk === false) return { ok: false, code: "checksum" };
            const dir = join(root, "toolchain", "ollama", "0.40.16");
            mkdirSync(join(dir, "bin"), { recursive: true });
            writeFileSync(join(dir, "bin", "ollama"), "");
            writeFileSync(join(dir, ".polaris-ready"), "0.40.16\n");
            return { ok: true };
        },
        serve: (_file, given) => {
            env = given;
            served++;
            up = true;
            return { kill: () => undefined, exited: new Promise<number>(() => undefined) };
        },
        hardware: async () => HW,
        freeDisk: async () => (options.free === undefined ? 500 * GIB : options.free),
        changed: () => undefined,
        sleep: async () => undefined
    };
    return { installer: new install.LocalInstaller(deps), calls, installed, served: () => served, env: () => env };
}

const frame = (action: object) => ({ v: 1, type: "local.install" as const, requestId: REQUEST, action }) as never;
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

describe("model install", () => {
    it("pulls into the Ollama already running, with progress, and ends done", async () => {
        const { installer, calls, installed } = rig();
        expect(installer.handle(frame({ kind: "pull", tag: "qwen3:8b", sizeBytes: 100 }))).toBe(true);
        await settle();
        expect(installed).toEqual([]);
        expect(calls.find((call) => call.url.endsWith("/api/pull"))?.body).toContain("\"model\":\"qwen3:8b\"");
        expect(calls.every((call) => call.url.startsWith("http://127.0.0.1:11434/"))).toBe(true);
        expect(installer.jobs()).toEqual([{ kind: "pull", tag: "qwen3:8b", step: "done" }]);
    });

    it("pulls a Hub quantization and keeps it when the weights are the file the Hub lists", async () => {
        const sha = "a".repeat(64);
        const { installer, calls } = rig({ pull: [{ status: "pulling", digest: `sha256:${sha}`, total: 100, completed: 100 }, { status: "success" }] });
        installer.handle(frame({ kind: "pull-hf", ref: "hf.co/owner/Model-GGUF:Q4_K_M", sizeBytes: 100, fileBytes: 100, sha256: sha }));
        await settle();
        expect(calls.find((call) => call.url.endsWith("/api/pull"))?.body).toContain("\"model\":\"hf.co/owner/Model-GGUF:Q4_K_M\"");
        expect(installer.jobs()).toEqual([{ kind: "pull", tag: "hf.co/owner/Model-GGUF:Q4_K_M", step: "done", checked: true }]);
    });

    it("keeps a Hub pull with a vision projector, matching the GGUF layer alone", async () => {
        const sha = "a".repeat(64);
        const { installer, calls } = rig({
            pull: [
                { status: "pulling", digest: `sha256:${sha}`, total: 100, completed: 100 },
                { status: "pulling", digest: `sha256:${"d".repeat(64)}`, total: 30, completed: 30 },
                { status: "success" }
            ]
        });
        installer.handle(frame({ kind: "pull-hf", ref: "hf.co/owner/Vision-GGUF:Q4_K_M", sizeBytes: 130, fileBytes: 100, sha256: sha }));
        await settle();
        expect(calls.some((call) => call.url.endsWith("/api/delete"))).toBe(false);
        expect(installer.jobs()).toEqual([{ kind: "pull", tag: "hf.co/owner/Vision-GGUF:Q4_K_M", step: "done", checked: true }]);
    });

    it("does not call a Hub pull checked when the Hub lists no hash", async () => {
        const { installer } = rig({ pull: [{ status: "pulling", digest: `sha256:${"e".repeat(64)}`, total: 100, completed: 100 }, { status: "success" }] });
        installer.handle(frame({ kind: "pull-hf", ref: "hf.co/owner/Model-GGUF:Q8_0", sizeBytes: 100, fileBytes: 100, sha256: null }));
        await settle();
        expect(installer.jobs()).toEqual([{ kind: "pull", tag: "hf.co/owner/Model-GGUF:Q8_0", step: "done" }]);
    });

    it("deletes a Hub pull whose weights are not the file the Hub lists, and says checksum", async () => {
        const { installer, calls } = rig({ pull: [{ status: "pulling", digest: `sha256:${"b".repeat(64)}`, total: 100, completed: 100 }, { status: "success" }] });
        installer.handle(frame({ kind: "pull-hf", ref: "hf.co/owner/Model-GGUF:Q4_K_M", sizeBytes: 100, fileBytes: 100, sha256: "a".repeat(64) }));
        await settle();
        expect(calls.some((call) => call.url.endsWith("/api/delete"))).toBe(true);
        expect(installer.jobs()).toEqual([{ kind: "pull", tag: "hf.co/owner/Model-GGUF:Q4_K_M", step: "failed", code: "checksum" }]);
    });

    it("matches weights by digest and size", () => {
        const layers = new Map([[`sha256:${"c".repeat(64)}`, { total: 10 }]]);
        expect(install.weightsMatch(layers, { sha256: "c".repeat(64), sizeBytes: 10 })).toBe(true);
        expect(install.weightsMatch(layers, { sha256: "c".repeat(64), sizeBytes: 11 })).toBe(false);
        expect(install.weightsMatch(layers, { sha256: null, sizeBytes: 11 })).toBe(true);
    });

    it("installs and starts the runtime first when nothing answers", async () => {
        const { installer, installed, served, env } = rig({ answering: false });
        installer.handle(frame({ kind: "pull", tag: "qwen3:8b", sizeBytes: 100 }));
        await settle();
        expect(installed[0]).toBe("https://github.com/ollama/ollama/releases/download/v0.40.16/ollama-linux-amd64.tar.zst");
        expect(served()).toBe(1);
        expect(env()).toMatchObject({
            OLLAMA_HOST: "127.0.0.1:11434",
            OLLAMA_KV_CACHE_TYPE: "f16",
            OLLAMA_KEEP_ALIVE: "5m",
            OLLAMA_NUM_PARALLEL: "1",
            OLLAMA_MAX_LOADED_MODELS: "0"
        });
        expect(installer.runtime()).toEqual({ version: "0.40.16", running: true });
        expect(installer.jobs().at(-1)).toEqual({ kind: "pull", tag: "qwen3:8b", step: "done" });
    });

    it("refuses a pull the disk cannot hold, before anything downloads", async () => {
        const { installer, calls } = rig({ free: 2 * GIB });
        installer.handle(frame({ kind: "pull", tag: "gpt-oss:20b", sizeBytes: 13 * GIB }));
        await settle();
        expect(calls).toEqual([]);
        expect(installer.jobs()).toEqual([{ kind: "pull", tag: "gpt-oss:20b", step: "failed", code: "disk" }]);
    });

    it("says what a failed runtime install was", async () => {
        const { installer } = rig({ answering: false, installOk: false });
        installer.handle(frame({ kind: "runtime" }));
        await settle();
        expect(installer.jobs()).toEqual([{ kind: "runtime", step: "failed", code: "checksum" }]);
    });

    it("turns a registry error into a word", async () => {
        const { installer } = rig({ pull: [{ error: "pull model manifest: file does not exist" }] });
        installer.handle(frame({ kind: "pull", tag: "nope:1b", sizeBytes: 100 }));
        await settle();
        expect(installer.jobs()).toEqual([{ kind: "pull", tag: "nope:1b", step: "failed", code: "not-found" }]);
    });

    it("keeps a paused pull and forgets a canceled one", async () => {
        const { installer } = rig();
        installer.handle(frame({ kind: "stop", tag: "qwen3:8b", keep: true }));
        await settle();
        expect(installer.jobs()).toEqual([{ kind: "pull", tag: "qwen3:8b", step: "paused" }]);
        installer.handle(frame({ kind: "stop", tag: "qwen3:8b", keep: false }));
        await settle();
        expect(installer.jobs()).toEqual([]);
    });

    it("reads pull lines and the disk margin", () => {
        expect(install.readPullLine("{\"status\":\"pulling x\",\"digest\":\"sha256:x\",\"total\":10,\"completed\":4}")).toEqual({ digest: "sha256:x", total: 10, completed: 4 });
        expect(install.readPullLine("not json")).toBeNull();
        expect(install.diskEnough(null, 10)).toBe(true);
        expect(install.diskEnough(GIB, GIB)).toBe(false);
    });
});

describe("the managed runtime's settings", () => {
    it("starts with the settings Polaris's own model servers run", () => {
        expect(install.managedOllamaEnvironment()).toEqual({
            OLLAMA_KV_CACHE_TYPE: "f16",
            OLLAMA_MAX_LOADED_MODELS: "0",
            OLLAMA_KEEP_ALIVE: "5m",
            OLLAMA_NUM_PARALLEL: "1"
        });
    });

    it("leaves flash attention to Ollama on auto, and keeps a quantized cache only with it", () => {
        const base = { flashAttention: "auto", kvCacheType: "q8_0", maxLoaded: 2, keepAliveMinutes: 30, parallel: 2 } as const;
        expect(install.managedOllamaEnvironment(base)).not.toHaveProperty("OLLAMA_FLASH_ATTENTION");
        expect(install.managedOllamaEnvironment(base).OLLAMA_KV_CACHE_TYPE).toBe("q8_0");
        expect(install.managedOllamaEnvironment({ ...base, flashAttention: "on" })).toMatchObject({ OLLAMA_FLASH_ATTENTION: "1", OLLAMA_KV_CACHE_TYPE: "q8_0", OLLAMA_KEEP_ALIVE: "30m" });
        expect(install.managedOllamaEnvironment({ ...base, flashAttention: "off" })).toMatchObject({ OLLAMA_FLASH_ATTENTION: "0", OLLAMA_KV_CACHE_TYPE: "f16" });
    });
});
