/**
 * Models on this computer in one click (`local-install` and `local-runtime` in
 * `docs/runner-protocol.md`): install the Ollama runtime when there is none,
 * keep it running while the app is open, pull a model with progress, stop
 * (pause or cancel) a pull, delete a model, and remove the runtime again; with
 * `local-runtime` also llama.cpp's own `llama-server`, loading and unloading a
 * model on either runtime, and the settings kept per model.
 *
 * Both runtimes are the vendors' portable builds, installed through the
 * toolchain (`toolchain.installTool`: pinned URL, SHA-256 checked before
 * unpacking, no admin rights, no installer window) into
 * `<userData>/toolchain/<tool>`, with models under `<userData>/models`. Both
 * listen on 127.0.0.1 only. When the person already runs their own Ollama on
 * its standard port, that one is used and nothing is installed.
 *
 * Pulls go through Ollama's own `/api/pull`, which downloads from its
 * registry or from Hugging Face (`hf.co/...`) and checks every blob's digest;
 * a stopped pull keeps what arrived, so pulling again resumes it (Ollama's
 * behavior). `llama-server` runs the very GGUF file Ollama pulled, found
 * through Ollama's manifest, so a model is downloaded once whichever runtime
 * runs it. It serves one model at a time on llama.cpp's standard port, where
 * the model servers this app looks for find it. Progress and failures are
 * machine words in `capabilities.localTasks` (and the Ollama ones also in
 * `localJobs`, which an older server reads).
 */

import { join } from "node:path";
import { homedir } from "node:os";
import { existsSync } from "node:fs";
import * as pins from "@toolchain/index";
import * as llamaPins from "@toolchain/llama";
import type { ServerFrame } from "./connection";
import * as ollamaPins from "@toolchain/ollama";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import * as protocol from "../../../../../dashboard/packages/core/src/runner-protocol";
import type * as models from "../../../../../dashboard/packages/core/src/local-models/index";

type Job = protocol.LocalJob;
type Task = protocol.LocalTask;
type Engine = protocol.LocalEngine;
type Settings = protocol.LocalModelSettings;
type InstallFrame = ServerFrame & { type: "local.install"; };

/** The address the managed runtime listens on; never anything but loopback. */
export const OLLAMA_ADDRESS = "127.0.0.1:11434";
const OLLAMA_URL = `http://${OLLAMA_ADDRESS}`;
/** llama.cpp's standard port, where `local-models` looks for a llama.cpp server. */
export const LLAMA_PORT = 8080;
const LLAMA_URL = `http://127.0.0.1:${LLAMA_PORT}`;
const GIB = 1024 ** 3;
const START_WAIT_MS = 20_000;
/** A large model takes minutes to read from disk into memory. */
const LOAD_WAIT_MS = 600_000;
const PROGRESS_EVERY_MS = 1000;
/** Context a model gets on llama.cpp when its settings name none: the
 *  model's own can be a million tokens, which no computer holds. */
const DEFAULT_CONTEXT = 8192;
const SETTINGS_FILE = "polaris-model-settings.json";

export interface ServeProcess {
    kill(): void;
    readonly exited: Promise<number>;
}

export interface InstallDeps {
    readonly platform: string;
    readonly arch: string;
    /** `<userData>/toolchain`. */
    readonly toolRoot: string;
    /** `<userData>/models`, OLLAMA_MODELS for the managed runtime. */
    readonly modelsDir: string;
    /** Where the person's own Ollama keeps models, looked in after `modelsDir`. */
    readonly ownModelsDir?: string;
    readonly fetch: typeof fetch;
    readonly install: (item: pins.ToolchainDownload, onProgress: (received?: number, total?: number, step?: "download" | "verify" | "install") => void, signal: AbortSignal) => Promise<{ ok: true; } | { ok: false; code: string; }>;
    /** Starts `file` with these arguments and environment, no shell, no window. */
    readonly serve: (file: string, args: readonly string[], env: Record<string, string>) => ServeProcess;
    readonly hardware: () => Promise<models.LocalHardware>;
    readonly freeDisk: (dir: string) => Promise<number | null>;
    /** Something changed: announce capabilities (throttled by the caller). */
    readonly changed: () => void;
    readonly sleep?: (ms: number) => Promise<void>;
}

/** Room a pull needs: the download, a margin, and a GiB to spare. Pure. */
export function diskEnough(free: number | null, sizeBytes: number): boolean {
    return free === null || free >= sizeBytes * 1.05 + GIB;
}

/** What one NDJSON line of `/api/pull` adds: per-layer totals, an error, or
 *  success. Pure. */
export function readPullLine(line: string): { digest?: string; total?: number; completed?: number; error?: string; success?: true; } | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(line);
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== "object") return null;
    const entry = parsed as { status?: unknown; digest?: unknown; total?: unknown; completed?: unknown; error?: unknown; };
    if (typeof entry.error === "string") return { error: entry.error.slice(0, 300) };
    if (entry.status === "success") return { success: true };
    const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined);
    return {
        ...(typeof entry.digest === "string" ? { digest: entry.digest.slice(0, 100) } : {}),
        ...(num(entry.total) !== undefined ? { total: num(entry.total) } : {}),
        ...(num(entry.completed) !== undefined ? { completed: num(entry.completed) } : {})
    };
}

/** The failure word for an Ollama pull error. Pure. */
export function pullFailure(error: string): NonNullable<Job["code"]> {
    if (/file does not exist|not found|manifest unknown/i.test(error)) return "not-found";
    if (/no space|disk/i.test(error)) return "disk";
    return "registry";
}

/** The failure word for a load Ollama or llama-server refused. Pure. */
export function loadFailure(status: number, error: string): NonNullable<Task["code"]> {
    if (status === 404 || /not found/i.test(error)) return "not-found";
    if (/memory|out of memory|oom|cudaMalloc|insufficient/i.test(error)) return "memory";
    return "install";
}

/** Ollama's `keep_alive` for a model's minutes: `-1` keeps it, a number of
 *  minutes otherwise, Ollama's own (5) when unset. Pure. */
export function keepAliveOf(settings: Settings): string | number {
    const minutes = settings.keepAliveMinutes;
    if (minutes === undefined) return "5m";
    return minutes < 0 ? -1 : `${minutes}m`;
}

/**
 * Where Ollama keeps a model's manifest, relative to its models directory:
 * `manifests/registry.ollama.ai/library/<name>/<tag>` for the registry's own,
 * `manifests/registry.ollama.ai/<user>/<name>/<tag>` for a user's, and
 * `manifests/hf.co/<owner>/<repo>/<quant>` for a Hub reference. Null for a
 * name that is neither. Pure.
 */
export function manifestPath(tag: string): string[] | null {
    const parsed = protocol.localInstallActionSchema.safeParse({ kind: "remove", tag });
    if (!parsed.success) return null;
    const colon = tag.lastIndexOf(":");
    const name = tag.slice(0, colon).split("/");
    const version = tag.slice(colon + 1);
    if (name[0] === "hf.co") return ["manifests", ...name, version];
    return ["manifests", "registry.ollama.ai", ...(name.length === 1 ? ["library", name[0]!] : name), version];
}

/** The GGUF file and vision projector a manifest names, as blob paths
 *  relative to the models directory. Null for anything else. Pure. */
export function ggufOfManifest(raw: unknown): { model: string[]; projector: string[] | null; } | null {
    if (!raw || typeof raw !== "object") return null;
    const layers = (raw as { layers?: unknown; }).layers;
    if (!Array.isArray(layers)) return null;
    const blob = (mediaType: string): string[] | null => {
        const layer = layers.find((entry) => entry && typeof entry === "object" && (entry as { mediaType?: unknown; }).mediaType === mediaType) as { digest?: unknown; } | undefined;
        const digest = layer?.digest;
        return typeof digest === "string" && /^sha256:[a-f0-9]{64}$/.test(digest) ? ["blobs", digest.replace(":", "-")] : null;
    };
    const model = blob("application/vnd.ollama.image.model");
    return model ? { model, projector: blob("application/vnd.ollama.image.projector") } : null;
}

/** `llama-server`'s arguments for one model with its settings. Paths are the
 *  ones `ggufOfManifest` built under the models directory. Pure. */
export function llamaServerArgs(input: { model: string; projector: string | null; tag: string; settings: Settings; }): string[] {
    const { settings } = input;
    const flash = settings.flashAttention ?? "auto";
    // A quantized V cache needs flash attention; with it off both stay f16.
    const kv = flash === "off" ? "f16" : (settings.kvCacheType ?? "f16");
    const layers = settings.gpuLayers ?? -1;
    const args = [
        "--host", "127.0.0.1",
        "--port", String(LLAMA_PORT),
        "--model", input.model,
        "--alias", input.tag,
        "--ctx-size", String(settings.contextLength ?? DEFAULT_CONTEXT),
        "--n-gpu-layers", layers < 0 ? "all" : String(layers),
        "--flash-attn", flash,
        "--cache-type-k", kv,
        "--cache-type-v", kv,
        "--jinja",
        "--no-webui"
    ];
    if (input.projector) args.push("--mmproj", input.projector);
    return args;
}

/** Jobs an older server can read in `localJobs`: Ollama's, with its tags and
 *  its words only. Pure. */
export function legacyJobs(tasks: readonly Task[]): Job[] {
    const out: Job[] = [];
    for (const task of tasks) {
        if (task.kind === "load" || (task.engine !== undefined && task.engine !== "ollama")) continue;
        const { engine: _engine, ...rest } = task;
        const parsed = protocol.localJobSchema.safeParse(rest);
        if (parsed.success) out.push(parsed.data);
    }
    return out;
}

/** Ollama's `/api/ps` answer as loaded models. Pure. */
export function readLoaded(raw: unknown): NonNullable<protocol.RunnerCapabilities["localLoaded"]> {
    const list = raw && typeof raw === "object" ? (raw as { models?: unknown; }).models : null;
    if (!Array.isArray(list)) return [];
    const num = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined);
    const out: NonNullable<protocol.RunnerCapabilities["localLoaded"]> = [];
    for (const entry of list.slice(0, protocol.LOCAL_LOADED_LIMIT)) {
        if (!entry || typeof entry !== "object") continue;
        const { name, size, size_vram: vram, expires_at: until } = entry as Record<string, unknown>;
        if (typeof name !== "string" || !name || name.length > 240) continue;
        // Ollama answers a far-future time for a model kept until unloaded.
        const kept = typeof until === "string" && /^\d{4}-/.test(until) && Number(until.slice(0, 4)) < 2200;
        out.push({
            engine: "ollama",
            tag: name,
            ...(num(size) !== undefined ? { sizeBytes: num(size) } : {}),
            ...(num(vram) !== undefined ? { vramBytes: num(vram) } : {}),
            ...(kept ? { until: (until as string).slice(0, 40) } : {})
        });
    }
    return out;
}

export class LocalInstaller {
    readonly #tasks: Task[] = [];
    readonly #aborts = new Map<string, AbortController>();
    #serve: ServeProcess | null = null;
    #starting: Promise<boolean> | null = null;
    #llama: { child: ServeProcess; tag: string; } | null = null;
    #loaded: NonNullable<protocol.RunnerCapabilities["localLoaded"]> = [];
    #settings: Map<string, Settings> | null = null;

    constructor(private readonly deps: InstallDeps) {}

    /** Takes a `local.install`; anything else is left to the others. */
    handle(frame: ServerFrame): boolean {
        if (frame.type !== "local.install") return false;
        void this.#act(frame);
        return true;
    }

    /** What an older server reads (`localJobs`). */
    jobs(): Job[] {
        return legacyJobs(this.#tasks);
    }

    /** Every job (`localTasks`). */
    tasks(): Task[] {
        return this.#tasks.map((task) => ({ ...task }));
    }

    loaded(): NonNullable<protocol.RunnerCapabilities["localLoaded"]> {
        return this.#loaded.map((entry) => ({ ...entry }));
    }

    /** The settings kept per model (`localSettings`). */
    async settings(): Promise<NonNullable<protocol.RunnerCapabilities["localSettings"]>> {
        const kept = await this.#readSettings();
        return [...kept].slice(0, protocol.LOCAL_SETTINGS_LIMIT).map(([tag, settings]) => ({ tag, settings }));
    }

    #download(hardware: models.LocalHardware): pins.ToolchainDownload | null {
        return ollamaPins.resolveOllamaDownload(this.deps.platform, this.deps.arch, hardware.gpus.some((gpu) => gpu.vendor === "amd"));
    }

    #llamaDownload(hardware: models.LocalHardware): pins.ToolchainDownload | null {
        const flavor = llamaPins.llamaFlavor(this.deps.platform, this.deps.arch, hardware.gpus.map((gpu) => gpu.vendor));
        return flavor ? llamaPins.resolveLlamaDownload(this.deps.platform, this.deps.arch, flavor) : null;
    }

    #binary(): string | null {
        const dir = join(this.deps.toolRoot, "ollama", ollamaPins.OLLAMA_VERSION);
        if (!existsSync(join(dir, ".polaris-ready"))) return null;
        for (const candidate of ollamaPins.ollamaCommandCandidates(this.deps.platform)) if (existsSync(join(dir, candidate))) return join(dir, candidate);
        return null;
    }

    /** The `llama-server` Polaris installed here, any build of the pinned release. */
    #llamaBinary(): { file: string; dir: string; version: string; } | null {
        for (const flavor of ["cuda", "vulkan", "metal", "cpu"] as const) {
            const version = `${llamaPins.LLAMA_BUILD}-${flavor}`;
            const dir = join(this.deps.toolRoot, "llama-server", version);
            if (!existsSync(join(dir, ".polaris-ready"))) continue;
            for (const candidate of llamaPins.llamaCommandCandidates(this.deps.platform)) if (existsSync(join(dir, candidate))) return { file: join(dir, candidate), dir, version };
        }
        return null;
    }

    /** The Ollama Polaris installed here, when it did (`localRuntime`). */
    runtime(): { version: string; running: boolean; } | undefined {
        return this.#binary() ? { version: ollamaPins.OLLAMA_VERSION, running: this.#serve !== null } : undefined;
    }

    /** Every runtime Polaris installed here (`localRuntimes`). */
    runtimes(): NonNullable<protocol.RunnerCapabilities["localRuntimes"]> {
        const out: NonNullable<protocol.RunnerCapabilities["localRuntimes"]> = [];
        const ollama = this.runtime();
        if (ollama) out.push({ engine: "ollama", ...ollama });
        const llama = this.#llamaBinary();
        if (llama) out.push({ engine: "llamacpp", version: llama.version, running: this.#llama !== null });
        return out;
    }

    async #answering(url = `${OLLAMA_URL}/api/version`): Promise<boolean> {
        try {
            const answer = await this.deps.fetch(url, { signal: AbortSignal.timeout(1500), redirect: "error" });
            return answer.ok;
        } catch {
            return false;
        }
    }

    #sleep(ms: number): Promise<void> {
        return (this.deps.sleep ?? ((wait: number) => new Promise<void>((resolve) => setTimeout(resolve, wait))))(ms);
    }

    #environment(): Record<string, string> {
        const env: Record<string, string> = {};
        for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
        return env;
    }

    /** Start the managed runtime when it is installed and nothing answers on
     *  the port yet. True once something answers. */
    ensureRunning(): Promise<boolean> {
        this.#starting ??= (async () => {
            if (await this.#answering()) return true;
            const binary = this.#binary();
            if (!binary) return false;
            if (!this.#serve) {
                const env = this.#environment();
                env.OLLAMA_HOST = OLLAMA_ADDRESS;
                env.OLLAMA_MODELS = this.deps.modelsDir;
                const child = this.deps.serve(binary, ["serve"], env);
                this.#serve = child;
                void child.exited.then(() => {
                    if (this.#serve === child) this.#serve = null;
                    this.deps.changed();
                });
            }
            for (let waited = 0; waited < START_WAIT_MS; waited += 500) {
                if (await this.#answering()) return true;
                await this.#sleep(500);
            }
            return false;
        })().finally(() => {
            this.#starting = null;
        });
        return this.#starting;
    }

    /** Read again what is in memory; true when it changed. */
    async refreshLoaded(): Promise<boolean> {
        let ollama: NonNullable<protocol.RunnerCapabilities["localLoaded"]> = [];
        try {
            const answer = await this.deps.fetch(`${OLLAMA_URL}/api/ps`, { signal: AbortSignal.timeout(1500), redirect: "error" });
            if (answer.ok) ollama = readLoaded(await answer.json());
        } catch {
            ollama = [];
        }
        const llama = this.#llama ? [{ engine: "llamacpp" as const, tag: this.#llama.tag }] : [];
        const next = [...llama, ...ollama].slice(0, protocol.LOCAL_LOADED_LIMIT);
        const changed = JSON.stringify(next) !== JSON.stringify(this.#loaded);
        this.#loaded = next;
        return changed;
    }

    dispose(): void {
        for (const abort of this.#aborts.values()) abort.abort();
        this.#serve?.kill();
        this.#serve = null;
        this.#llama?.child.kill();
        this.#llama = null;
    }

    #key(kind: Task["kind"], engine: Engine | undefined, tag: string | undefined): string {
        return `${kind}|${engine ?? "ollama"}|${tag ?? ""}`;
    }

    #set(task: Task): void {
        const key = this.#key(task.kind, task.engine, task.tag);
        const at = this.#tasks.findIndex((entry) => this.#key(entry.kind, entry.engine, entry.tag) === key);
        if (at >= 0) this.#tasks.splice(at, 1);
        this.#tasks.push(task);
        while (this.#tasks.length > protocol.LOCAL_JOB_LIMIT) this.#tasks.shift();
        this.deps.changed();
    }

    #drop(kind: Task["kind"], tag?: string, engine?: Engine): void {
        const key = this.#key(kind, engine, tag);
        const at = this.#tasks.findIndex((entry) => this.#key(entry.kind, entry.engine, entry.tag) === key);
        if (at >= 0) this.#tasks.splice(at, 1);
        this.deps.changed();
    }

    async #act(frame: InstallFrame): Promise<void> {
        const action = frame.action;
        if (action.kind === "runtime") return void (await this.#installRuntime(action.engine ?? "ollama"));
        if (action.kind === "uninstall") return action.engine === "llamacpp" ? this.#uninstallLlama() : this.#uninstall(action.models);
        if (action.kind === "pull") return this.#pull(action.tag, action.sizeBytes);
        if (action.kind === "stop") {
            this.#aborts.get(action.tag)?.abort();
            this.#aborts.delete(action.tag);
            if (action.keep) this.#set({ kind: "pull", tag: action.tag, step: "paused" });
            else this.#drop("pull", action.tag);
            return;
        }
        if (action.kind === "remove") return this.#remove(action.tag);
        if (action.kind === "load") return this.#load(action.tag);
        if (action.kind === "unload") return this.#unload(action.tag);
        if (action.kind === "settings") return this.#saveSettings(action.tag, action.settings);
    }

    /** Install (when needed) and, for Ollama, start a runtime. True once ready. */
    async #installRuntime(engine: Engine): Promise<boolean> {
        const key = `runtime:${engine}`;
        const label = engine === "ollama" ? {} : { engine };
        if (this.#aborts.has(key)) return false;
        if (engine === "ollama" ? await this.ensureRunning() : this.#llamaBinary() !== null) {
            this.#drop("runtime", undefined, engine === "ollama" ? undefined : engine);
            return true;
        }
        const hardware = await this.deps.hardware();
        const download = engine === "ollama" ? this.#download(hardware) : this.#llamaDownload(hardware);
        if (!download) {
            this.#set({ kind: "runtime", ...label, step: "failed", code: "unsupported" });
            return false;
        }
        const abort = new AbortController();
        this.#aborts.set(key, abort);
        try {
            const free = await this.deps.freeDisk(this.deps.toolRoot);
            // The CUDA builds are the largest pieces; the margin covers unpacking them.
            if (!diskEnough(free, 4 * GIB)) {
                this.#set({ kind: "runtime", ...label, step: "failed", code: "disk" });
                return false;
            }
            this.#set({ kind: "runtime", ...label, step: "download" });
            let last = 0;
            const result = await this.deps.install(
                download,
                (received, total, step = "download") => {
                    const now = Date.now();
                    if (step === "download" && now - last < PROGRESS_EVERY_MS) return;
                    last = now;
                    this.#set({ kind: "runtime", ...label, step, ...(received !== undefined ? { received } : {}), ...(total !== undefined ? { total } : {}) });
                },
                abort.signal
            );
            if (!result.ok) {
                const known = ["offline", "checksum", "disk", "unsupported", "blocked", "install"] as const;
                this.#set({ kind: "runtime", ...label, step: "failed", code: (known as readonly string[]).includes(result.code) ? (result.code as Job["code"]) : "install" });
                return false;
            }
            this.#set({ kind: "runtime", ...label, step: "install" });
            if (engine === "ollama" ? !(await this.ensureRunning()) : this.#llamaBinary() === null) {
                this.#set({ kind: "runtime", ...label, step: "failed", code: "install" });
                return false;
            }
            this.#set({ kind: "runtime", ...label, step: "done" });
            return true;
        } finally {
            this.#aborts.delete(key);
        }
    }

    async #pull(tag: string, sizeBytes: number): Promise<void> {
        if (this.#aborts.has(tag)) return;
        const free = await this.deps.freeDisk(this.deps.modelsDir);
        if (!diskEnough(free, sizeBytes)) return this.#set({ kind: "pull", tag, step: "failed", code: "disk" });
        // One click: the runtime first, when there is none.
        if (!(await this.ensureRunning()) && !(await this.#installRuntime("ollama"))) return this.#set({ kind: "pull", tag, step: "failed", code: "install" });
        const abort = new AbortController();
        this.#aborts.set(tag, abort);
        this.#set({ kind: "pull", tag, step: "pull", received: 0, total: sizeBytes });
        try {
            const answer = await this.deps.fetch(`${OLLAMA_URL}/api/pull`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ model: tag, name: tag, stream: true }),
                signal: abort.signal,
                redirect: "error"
            });
            if (!answer.ok || !answer.body) return this.#set({ kind: "pull", tag, step: "failed", code: answer.status === 404 ? "not-found" : "registry" });
            const layers = new Map<string, { total: number; completed: number; }>();
            const decoder = new TextDecoder();
            let buffered = "";
            let last = 0;
            const reader = answer.body.getReader();
            for (let read = await reader.read(); !read.done; read = await reader.read()) {
                buffered += decoder.decode(read.value, { stream: true });
                const lines = buffered.split("\n");
                buffered = lines.pop() ?? "";
                for (const line of lines) {
                    const part = line.trim() ? readPullLine(line.trim()) : null;
                    if (!part) continue;
                    if (part.error) return this.#set({ kind: "pull", tag, step: "failed", code: pullFailure(part.error) });
                    if (part.success) {
                        this.#set({ kind: "pull", tag, step: "done" });
                        return;
                    }
                    if (part.digest && part.total !== undefined) layers.set(part.digest, { total: part.total, completed: part.completed ?? 0 });
                    const now = Date.now();
                    if (now - last >= PROGRESS_EVERY_MS && layers.size > 0) {
                        last = now;
                        let received = 0;
                        let total = 0;
                        for (const layer of layers.values()) {
                            received += layer.completed;
                            total += layer.total;
                        }
                        this.#set({ kind: "pull", tag, step: "pull", received, total: Math.max(total, sizeBytes) });
                    }
                }
            }
            // The stream ended without a word of success: treat as stopped.
            if (!abort.signal.aborted) this.#set({ kind: "pull", tag, step: "failed", code: "offline" });
        } catch {
            if (!abort.signal.aborted) this.#set({ kind: "pull", tag, step: "failed", code: "offline" });
        } finally {
            if (this.#aborts.get(tag) === abort) this.#aborts.delete(tag);
        }
    }

    async #remove(tag: string): Promise<void> {
        this.#aborts.get(tag)?.abort();
        this.#aborts.delete(tag);
        if (this.#llama?.tag === tag) await this.#stopLlama();
        if (await this.ensureRunning()) {
            await this.deps
                .fetch(`${OLLAMA_URL}/api/delete`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: tag, name: tag }), redirect: "error" })
                .catch(() => null);
        }
        const kept = await this.#readSettings();
        if (kept.delete(tag)) await this.#writeSettings(kept);
        this.#drop("pull", tag);
        this.#drop("load", tag, "ollama");
        this.#drop("load", tag, "llamacpp");
        await this.refreshLoaded();
    }

    async #uninstall(withModels: boolean): Promise<void> {
        for (const abort of this.#aborts.values()) abort.abort();
        this.#aborts.clear();
        const serve = this.#serve;
        this.#serve = null;
        serve?.kill();
        if (serve) await Promise.race([serve.exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
        // Only what Polaris itself put here; the person's own Ollama is never touched.
        await rm(join(this.deps.toolRoot, "ollama"), { recursive: true, force: true }).catch(() => undefined);
        if (withModels) {
            await this.#stopLlama();
            await rm(this.deps.modelsDir, { recursive: true, force: true }).catch(() => undefined);
            this.#settings = new Map();
        }
        this.#tasks.splice(0, this.#tasks.length, ...this.#tasks.filter((task) => task.engine === "llamacpp" && task.kind === "runtime"));
        await this.refreshLoaded();
        this.deps.changed();
    }

    async #uninstallLlama(): Promise<void> {
        this.#aborts.get("runtime:llamacpp")?.abort();
        await this.#stopLlama();
        await rm(join(this.deps.toolRoot, "llama-server"), { recursive: true, force: true }).catch(() => undefined);
        this.#drop("runtime", undefined, "llamacpp");
        await this.refreshLoaded();
    }

    async #stopLlama(): Promise<void> {
        const running = this.#llama;
        this.#llama = null;
        if (!running) return;
        running.child.kill();
        await Promise.race([running.child.exited, this.#sleep(5000)]);
    }

    async #readSettings(): Promise<Map<string, Settings>> {
        if (this.#settings) return this.#settings;
        const kept = new Map<string, Settings>();
        try {
            const raw = JSON.parse(await readFile(join(this.deps.modelsDir, SETTINGS_FILE), "utf8")) as { models?: unknown; };
            const list = protocol.runnerCapabilitiesSchema.shape.localSettings.safeParse(raw.models);
            for (const entry of (list.success ? list.data : undefined) ?? []) kept.set(entry.tag, entry.settings);
        } catch {
            // None kept yet, or a file this app did not write: start empty.
        }
        this.#settings = kept;
        return kept;
    }

    async #writeSettings(kept: Map<string, Settings>): Promise<void> {
        await mkdir(this.deps.modelsDir, { recursive: true });
        const file = join(this.deps.modelsDir, SETTINGS_FILE);
        const temp = `${file}.${process.pid}.tmp`;
        await writeFile(temp, JSON.stringify({ models: [...kept].map(([tag, settings]) => ({ tag, settings })) }));
        await rename(temp, file);
    }

    async #saveSettings(tag: string, settings: Settings): Promise<void> {
        const kept = await this.#readSettings();
        // The oldest out when full: the limit is what a report carries.
        if (!kept.has(tag) && kept.size >= protocol.LOCAL_SETTINGS_LIMIT) kept.delete(kept.keys().next().value!);
        kept.set(tag, settings);
        await this.#writeSettings(kept).catch(() => undefined);
        this.deps.changed();
        // A loaded model takes its new settings now.
        if (this.#loaded.some((entry) => entry.tag === tag)) await this.#load(tag);
    }

    /** The GGUF files of a model Ollama pulled: Polaris's models first, then
     *  the person's own Ollama's. */
    async #ggufOf(tag: string): Promise<{ model: string; projector: string | null; } | null> {
        const relative = manifestPath(tag);
        if (!relative) return null;
        const dirs = [this.deps.modelsDir, this.deps.ownModelsDir ?? join(homedir(), ".ollama", "models")];
        for (const dir of dirs) {
            try {
                const found = ggufOfManifest(JSON.parse(await readFile(join(dir, ...relative), "utf8")));
                if (found && existsSync(join(dir, ...found.model))) return { model: join(dir, ...found.model), projector: found.projector && existsSync(join(dir, ...found.projector)) ? join(dir, ...found.projector) : null };
            } catch {
                // Not in this directory.
            }
        }
        return null;
    }

    async #load(tag: string): Promise<void> {
        const settings = (await this.#readSettings()).get(tag) ?? {};
        const engine: Engine = settings.engine ?? "ollama";
        const other: Engine = engine === "ollama" ? "llamacpp" : "ollama";
        this.#drop("load", tag, other);
        this.#set({ kind: "load", engine, tag, step: "load" });
        const fail = (code: NonNullable<Task["code"]>) => this.#set({ kind: "load", engine, tag, step: "failed", code });
        if (engine === "ollama") {
            if (this.#llama?.tag === tag) await this.#stopLlama();
            if (!(await this.ensureRunning())) return fail("install");
            const options: Record<string, number> = {};
            if (settings.contextLength !== undefined) options.num_ctx = settings.contextLength;
            if (settings.gpuLayers !== undefined && settings.gpuLayers >= 0) options.num_gpu = settings.gpuLayers;
            const answer = await this.#generate({ model: tag, keep_alive: keepAliveOf(settings), ...(Object.keys(options).length ? { options } : {}) }, LOAD_WAIT_MS);
            if (!answer.ok) return fail(loadFailure(answer.status, answer.error));
        } else {
            if (!this.#llamaBinary() && !(await this.#installRuntime("llamacpp"))) return fail("install");
            const files = await this.#ggufOf(tag);
            if (!files) return fail("not-found");
            // One copy in memory: Ollama lets go of it first.
            await this.#generate({ model: tag, keep_alive: 0 }, 10_000);
            await this.#stopLlama();
            if (await this.#answering(`${LLAMA_URL}/health`)) return fail("port");
            const started = this.#startLlama(tag, files, settings);
            if (!started) return fail("install");
            const ready = await this.#waitForLlama(started);
            if (ready !== true) return fail(ready);
        }
        this.#set({ kind: "load", engine, tag, step: "done" });
        await this.refreshLoaded();
        this.deps.changed();
    }

    #startLlama(tag: string, files: { model: string; projector: string | null; }, settings: Settings): ServeProcess | null {
        const binary = this.#llamaBinary();
        if (!binary) return null;
        const env = this.#environment();
        // The CUDA runtime pack may unpack beside the binary or in its own folder.
        const libraries = llamaPins.llamaLibraryDirs().map((dir) => join(binary.dir, dir));
        const pathKey = this.deps.platform === "win32" ? "PATH" : this.deps.platform === "darwin" ? "DYLD_LIBRARY_PATH" : "LD_LIBRARY_PATH";
        env[pathKey] = [...libraries, env[pathKey] ?? ""].filter(Boolean).join(this.deps.platform === "win32" ? ";" : ":");
        const child = this.deps.serve(binary.file, llamaServerArgs({ ...files, tag, settings }), env);
        this.#llama = { child, tag };
        void child.exited.then(() => {
            if (this.#llama?.child === child) {
                this.#llama = null;
                void this.refreshLoaded().then(() => this.deps.changed());
            }
        });
        return child;
    }

    /** True once `llama-server` answers healthy; a failure word when it exits
     *  first or never gets there. */
    async #waitForLlama(child: ServeProcess): Promise<true | NonNullable<Task["code"]>> {
        let exited = false;
        void child.exited.then(() => {
            exited = true;
        });
        for (let waited = 0; waited < LOAD_WAIT_MS; waited += 1000) {
            if (exited) return "memory";
            if (await this.#answering(`${LLAMA_URL}/health`)) return true;
            await this.#sleep(1000);
        }
        await this.#stopLlama();
        return "install";
    }

    async #generate(body: Record<string, unknown>, timeout: number): Promise<{ ok: boolean; status: number; error: string; }> {
        try {
            const answer = await this.deps.fetch(`${OLLAMA_URL}/api/generate`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ ...body, stream: false }),
                signal: AbortSignal.timeout(timeout),
                redirect: "error"
            });
            const text = answer.ok ? "" : (await answer.text().catch(() => "")).slice(0, 300);
            return { ok: answer.ok, status: answer.status, error: text };
        } catch {
            return { ok: false, status: 0, error: "" };
        }
    }

    async #unload(tag: string): Promise<void> {
        if (this.#llama?.tag === tag) await this.#stopLlama();
        if (this.#loaded.some((entry) => entry.engine === "ollama" && entry.tag === tag) || (await this.#answering())) await this.#generate({ model: tag, keep_alive: 0 }, 10_000);
        this.#drop("load", tag, "ollama");
        this.#drop("load", tag, "llamacpp");
        await this.refreshLoaded();
        this.deps.changed();
    }
}
