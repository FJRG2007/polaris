import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { llamaCandidates } from "@toolchain/llama";
import * as engines from "../../src/main/runner/computer-engine";

const TAG = "hf.co/org/repo:Q4_K_M";
const BLOB = `sha256-${"a".repeat(64)}`;
const MANIFEST = JSON.stringify({ layers: [{ mediaType: "application/vnd.ollama.image.model", digest: BLOB.replace("-", ":") }] });
const HASH = "b".repeat(64);

function offer(build: string, name = `llama-${build}-bin-win-cpu-x64.zip`) {
    return { build, slowerThan: 0.6, variants: [{ device: "cpu" as const, files: [{ name, sha256: HASH }] }] };
}

/** A computer whose disk, downloads and programs are all in memory. */
function computer(options: { speeds?: Record<string, number>; broken?: string[]; } = {}) {
    const files = new Map<string, string>([
        [join("models", "manifests", "hf.co", "org", "repo", "Q4_K_M"), MANIFEST],
        [join("models", "blobs", BLOB), ""]
    ]);
    const spawned: { file: string; args: readonly string[]; env: Record<string, string>; killed: boolean; }[] = [];
    const installed: { url: string; sha256?: string; }[] = [];
    const asked: { url: string; body: Record<string, unknown> | null; }[] = [];
    let running: string | null = null;
    const service = new engines.ComputerEngines({
        platform: "win32",
        arch: "x64",
        toolRoot: "tools",
        modelsDirs: ["models"],
        stateFile: "state.json",
        read: async (file) => files.get(file) ?? null,
        write: async (file, text) => void files.set(file, text),
        exists: (file) => files.has(file),
        remove: async () => undefined,
        list: async () => [],
        changed: () => undefined,
        sleep: async () => undefined,
        freePort: async () => 5000 + spawned.length,
        gpuVendors: async () => [],
        ollama: { ensureRunning: async () => true, stop: vi.fn(async () => undefined) },
        install: async (root, item) => {
            installed.push(item);
            const dir = join(root, "llama", item.version);
            files.set(join(dir, ".polaris-ready"), "");
            files.set(join(dir, "llama-server.exe"), "");
            return { ok: true };
        },
        spawn: (file, args, env) => {
            const process = { file, args, env, killed: false };
            spawned.push(process);
            running = /b\d+/.exec(file)![0];
            return {
                kill: () => {
                    process.killed = true;
                },
                exited: new Promise<number>(() => undefined),
                output: () => "load_tensors: CPU model buffer size = 1024.00 MiB"
            };
        },
        fetch: (async (url: string, init?: { body?: string; }) => {
            const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : null;
            asked.push({ url, body });
            if (url.endsWith("/health")) return new Response("{}", { status: options.broken?.includes(running!) ? 503 : 200 });
            if (url.endsWith("/completion")) return Response.json({ timings: { predicted_per_second: options.speeds?.[running!] ?? 40, prompt_ms: 12 } });
            if (url.endsWith("/api/ps")) return Response.json({ models: [] });
            return Response.json({ eval_count: 100, eval_duration: 5e9, prompt_eval_duration: 2e7 });
        }) as unknown as typeof fetch
    });
    return { service, spawned, installed, asked, files };
}

describe("reading Ollama's store", () => {
    it("finds a manifest for a library, a user and a Hub name, and refuses a path that climbs", () => {
        expect(engines.manifestParts("qwen3:8b")).toEqual(["manifests", "registry.ollama.ai", "library", "qwen3", "8b"]);
        expect(engines.manifestParts("someone/model")).toEqual(["manifests", "registry.ollama.ai", "someone", "model", "latest"]);
        expect(engines.manifestParts(TAG)).toEqual(["manifests", "hf.co", "org", "repo", "Q4_K_M"]);
        expect(engines.manifestParts("../../etc:passwd")).toBeNull();
    });

    it("gives the weights only when llama.cpp would run all of the model", () => {
        expect(engines.weightsBlob(MANIFEST)).toBe(BLOB);
        const withProjector = JSON.stringify({ layers: [{ mediaType: "application/vnd.ollama.image.projector" }, ...JSON.parse(MANIFEST).layers] });
        expect(engines.weightsBlob(withProjector)).toBeNull();
        expect(engines.weightsBlob("not json")).toBeNull();
    });
});

describe("the engine a model runs on", () => {
    const speed = (engine: "ollama" | "llamacpp", tokensPerSecond: number) => ({ tag: TAG, engine, tokensPerSecond, ttftMs: 1 });

    it("is Ollama until llama.cpp measures clearly faster, and the person's choice over both", () => {
        const auto = { engine: "auto" as const };
        expect(engines.chooseEngine(auto, [], TAG, true)).toEqual({ engine: "ollama", reason: "default" });
        expect(engines.chooseEngine(auto, [speed("ollama", 20), speed("llamacpp", 21)], TAG, true).engine).toBe("ollama");
        expect(engines.chooseEngine(auto, [speed("ollama", 20), speed("llamacpp", 30)], TAG, true)).toEqual({ engine: "llamacpp", reason: "faster" });
        expect(engines.chooseEngine({ engine: "ollama" }, [], TAG, true).reason).toBe("chosen");
        expect(engines.chooseEngine({ engine: "llamacpp" }, [], TAG, false)).toEqual({ engine: "ollama", reason: "unreadable" });
    });
});

describe("llama.cpp on the computer", () => {
    it("starts it on loopback with a random key in the environment, no key in the arguments", async () => {
        const host = computer();
        await expect(host.service.load(TAG, { engine: "llamacpp", contextLength: 4096, gpuLayers: 0 }, offer("b200"))).resolves.toBe(true);
        const [started] = host.spawned;
        expect(started!.args).toEqual(["--model", join("models", "blobs", BLOB), "--alias", TAG, "--host", "127.0.0.1", "--port", "5000", "--jinja", "--ctx-size", "4096", "--n-gpu-layers", "0"]);
        expect(started!.env.LLAMA_API_KEY!.length).toBeGreaterThan(20);
        expect(started!.args.join(" ")).not.toContain(started!.env.LLAMA_API_KEY!);
        expect(host.installed[0]!.url).toBe("https://github.com/ggml-org/llama.cpp/releases/download/b200/llama-b200-bin-win-cpu-x64.zip");
        expect(host.installed[0]!.sha256).toBe(HASH);
        const state = await host.service.snapshot();
        expect(state.loaded[0]).toMatchObject({ tag: TAG, engine: "llamacpp", memoryBytes: 1024 * 1024 * 1024 });
        expect(state.llama.build).toBe("b200");
        await expect(host.service.route(TAG, 4096)).resolves.toMatchObject({ url: "http://127.0.0.1:5000" });
    });

    it("installs no file this computer does not expect", async () => {
        const host = computer();
        await host.service.load(TAG, { engine: "llamacpp" }, offer("b200", "something-else.zip"));
        expect(host.installed).toEqual([]);
        expect(host.spawned).toEqual([]);
        expect((await host.service.snapshot()).loaded).toEqual([]);
    });

    it("goes back to the last build when a newer one does not load, or is much slower", async () => {
        for (const options of [{ broken: ["b300"] }, { speeds: { b300: 5 } }]) {
            const host = computer(options);
            await host.service.load(TAG, { engine: "llamacpp" }, offer("b200"));
            await expect(host.service.load(TAG, { engine: "llamacpp" }, offer("b300"))).resolves.toBe(true);
            const state = await host.service.snapshot();
            expect(state.llama).toEqual({ build: "b200", bad: ["b300"] });
            expect(host.spawned.at(-1)!.file).toContain("b200");
        }
    });

    it("leaves a turn to Ollama when the model is set to it", async () => {
        const host = computer();
        await host.service.load(TAG, { engine: "ollama", contextLength: 8192, keepAliveMinutes: 0 });
        expect(host.asked.find((call) => call.url.endsWith("/api/generate"))!.body).toMatchObject({ keep_alive: -1, options: { num_ctx: 8192 } });
        await expect(host.service.route(TAG)).resolves.toBeNull();
        expect((await host.service.snapshot()).speeds[0]).toMatchObject({ engine: "ollama", tokensPerSecond: 20 });
    });

    it("stops everything, keeping the settings", async () => {
        const host = computer();
        await host.service.load(TAG, { engine: "llamacpp" }, offer("b200"));
        await host.service.stop();
        expect(host.spawned[0]!.killed).toBe(true);
        const state = await host.service.snapshot();
        expect(state).toMatchObject({ stopped: true, loaded: [] });
        expect(state.settings).toEqual([{ tag: TAG, engine: "llamacpp" }]);
    });
});

describe("release files", () => {
    it("offers CUDA first on NVIDIA with its libraries, and always ends on the processor", () => {
        const windows = llamaCandidates("b1", "win32", "x64", ["nvidia"]);
        expect(windows.map((entry) => entry.device)).toEqual(["cuda", "cuda", "vulkan", "cpu"]);
        expect(windows[0]!.files).toEqual(["llama-b1-bin-win-cuda-13.5-x64.zip", "cudart-llama-bin-win-cuda-13.5-x64.zip"]);
        expect(llamaCandidates("b1", "linux", "arm64", []).map((entry) => entry.files[0])).toEqual(["llama-b1-bin-ubuntu-arm64.tar.gz"]);
        expect(llamaCandidates("b1", "darwin", "arm64", ["apple"])[0]!.device).toBe("metal");
        expect(llamaCandidates("b1", "freebsd", "x64", [])).toEqual([]);
    });
});
