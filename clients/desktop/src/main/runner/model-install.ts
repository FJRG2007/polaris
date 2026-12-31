/**
 * Models on this computer in one click (`local-install` in
 * `docs/runner-protocol.md`): install the Ollama runtime when there is none,
 * keep it running while the app is open, pull a model with progress, stop
 * (pause or cancel) a pull, delete a model, and remove the runtime again.
 *
 * The runtime is the vendor's portable build, installed through the toolchain
 * (`toolchain.installTool`: pinned URL, SHA-256 checked before unpacking, no
 * admin rights, no installer window) into `<userData>/toolchain/ollama`, with
 * its models under `<userData>/models`. It listens on 127.0.0.1 only. When
 * the person already runs their own Ollama on its standard port, that one is
 * used and nothing is installed.
 *
 * Pulls go through Ollama's own `/api/pull`, which downloads from its
 * registry and checks every blob's digest; a stopped pull keeps what arrived,
 * so pulling again resumes it (Ollama's behavior). Progress and failures are
 * machine words in `capabilities.localJobs`.
 */

import { join } from "node:path";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import * as pins from "@toolchain/index";
import type { ServerFrame } from "./connection";
import * as ollamaPins from "@toolchain/ollama";
import type * as protocol from "../../../../../dashboard/packages/core/src/runner-protocol";
import type * as models from "../../../../../dashboard/packages/core/src/local-models/index";
import * as engine from "../../../../../dashboard/packages/core/src/local-models/params";

type Job = protocol.LocalJob;
type InstallFrame = ServerFrame & { type: "local.install"; };

/** The address the managed runtime listens on; never anything but loopback. */
export const OLLAMA_ADDRESS = "127.0.0.1:11434";

/**
 * The engine settings the runtime Polaris installed here starts with: the
 * ones Polaris's own model servers run (`ollamaEnvironment`, the same
 * defaults), so a model loads the same way on a computer and on a server. A
 * variable the settings leave empty (flash attention on "auto") is not set at
 * all, which is Ollama's own choice. Pure.
 */
export function managedOllamaEnvironment(settings: engine.EngineSettings = engine.DEFAULT_ENGINE_SETTINGS): Record<string, string> {
    return Object.fromEntries(Object.entries(engine.ollamaEnvironment(settings)).filter(([, value]) => value !== ""));
}
const OLLAMA_URL = `http://${OLLAMA_ADDRESS}`;
const GIB = 1024 ** 3;
const START_WAIT_MS = 20_000;
const PROGRESS_EVERY_MS = 1000;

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
    readonly fetch: typeof fetch;
    readonly install: (item: pins.ToolchainDownload, onProgress: (received?: number, total?: number, step?: "download" | "verify" | "install") => void, signal: AbortSignal) => Promise<{ ok: true; } | { ok: false; code: string; }>;
    /** Starts `file serve` with this environment, no shell, no window. */
    readonly serve: (file: string, env: Record<string, string>) => ServeProcess;
    readonly hardware: () => Promise<models.LocalHardware>;
    readonly freeDisk: (dir: string) => Promise<number | null>;
    /** Something changed: announce capabilities (throttled by the caller). */
    readonly changed: () => void;
    /** The `local-engine` steps (`computer-engine.ts`). */
    readonly engines?: () => {
        load(tag: string, settings: protocol.ComputerLoadSettings, offer?: protocol.LlamaOffer): Promise<boolean>;
        unload(tag: string): Promise<void>;
        stop(): Promise<void>;
        dispose(): void;
    };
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

/**
 * Whether the weights that arrived are the file the Hub published: one layer
 * of the pull carries the SHA-256 and size the Hub lists for the GGUF. Ollama
 * checks every layer against its own manifest; this checks the manifest
 * against the Hub. No hash to compare (a file outside LFS) passes on Ollama's
 * check alone. Pure.
 */
export function weightsMatch(layers: ReadonlyMap<string, { total: number; }>, expected: { sha256: string | null; sizeBytes: number; }): boolean {
    if (!expected.sha256) return true;
    const layer = layers.get(`sha256:${expected.sha256}`);
    return layer !== undefined && (layer.total === 0 || layer.total === expected.sizeBytes);
}

/** The failure word for an Ollama pull error. Pure. */
export function pullFailure(error: string): NonNullable<Job["code"]> {
    if (/file does not exist|not found|manifest unknown/i.test(error)) return "not-found";
    if (/no space|disk/i.test(error)) return "disk";
    return "registry";
}

export class LocalInstaller {
    readonly #jobs: Job[] = [];
    readonly #aborts = new Map<string, AbortController>();
    #serve: ServeProcess | null = null;
    #starting: Promise<boolean> | null = null;

    constructor(private readonly deps: InstallDeps) {}

    /** Takes a `local.install`; anything else is left to the others. */
    handle(frame: ServerFrame): boolean {
        if (frame.type !== "local.install") return false;
        void this.#act(frame);
        return true;
    }

    jobs(): Job[] {
        return this.#jobs.map((job) => ({ ...job }));
    }

    #download(hardware: models.LocalHardware): pins.ToolchainDownload | null {
        return ollamaPins.resolveOllamaDownload(this.deps.platform, this.deps.arch, hardware.gpus.some((gpu) => gpu.vendor === "amd"));
    }

    #binary(): string | null {
        const dir = join(this.deps.toolRoot, "ollama", ollamaPins.OLLAMA_VERSION);
        if (!existsSync(join(dir, ".polaris-ready"))) return null;
        for (const candidate of ollamaPins.ollamaCommandCandidates(this.deps.platform)) if (existsSync(join(dir, candidate))) return join(dir, candidate);
        return null;
    }

    /** The runtime Polaris installed here, when it did. */
    runtime(): { version: string; running: boolean; } | undefined {
        return this.#binary() ? { version: ollamaPins.OLLAMA_VERSION, running: this.#serve !== null } : undefined;
    }

    async #answering(): Promise<boolean> {
        try {
            const answer = await this.deps.fetch(`${OLLAMA_URL}/api/version`, { signal: AbortSignal.timeout(1500), redirect: "error" });
            return answer.ok;
        } catch {
            return false;
        }
    }

    /** Start the managed runtime when it is installed and nothing answers on
     *  the port yet. True once something answers. */
    ensureRunning(): Promise<boolean> {
        this.#starting ??= (async () => {
            if (await this.#answering()) return true;
            const binary = this.#binary();
            if (!binary) return false;
            if (!this.#serve) {
                const env: Record<string, string> = {};
                for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
                Object.assign(env, managedOllamaEnvironment());
                env.OLLAMA_HOST = OLLAMA_ADDRESS;
                env.OLLAMA_MODELS = this.deps.modelsDir;
                const child = this.deps.serve(binary, env);
                this.#serve = child;
                void child.exited.then(() => {
                    if (this.#serve === child) this.#serve = null;
                    this.deps.changed();
                });
            }
            const sleep = this.deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
            for (let waited = 0; waited < START_WAIT_MS; waited += 500) {
                if (await this.#answering()) return true;
                await sleep(500);
            }
            return false;
        })().finally(() => {
            this.#starting = null;
        });
        return this.#starting;
    }

    dispose(): void {
        for (const abort of this.#aborts.values()) abort.abort();
        this.#serve?.kill();
        this.#serve = null;
    }

    #set(job: Job): void {
        const at = this.#jobs.findIndex((entry) => entry.kind === job.kind && entry.tag === job.tag);
        if (at >= 0) this.#jobs.splice(at, 1);
        this.#jobs.push(job);
        while (this.#jobs.length > 8) this.#jobs.shift();
        this.deps.changed();
    }

    #drop(kind: Job["kind"], tag?: string): void {
        const at = this.#jobs.findIndex((entry) => entry.kind === kind && entry.tag === tag);
        if (at >= 0) this.#jobs.splice(at, 1);
        this.deps.changed();
    }

    async #act(frame: InstallFrame): Promise<void> {
        const action = frame.action;
        if (action.kind === "runtime") return void (await this.#installRuntime());
        if (action.kind === "uninstall") return this.#uninstall(action.models);
        if (action.kind === "pull") return this.#pull(action.tag, action.sizeBytes);
        if (action.kind === "pull-hf") return this.#pull(action.ref, action.sizeBytes, { sha256: action.sha256, sizeBytes: action.fileBytes });
        if (action.kind === "stop") {
            this.#aborts.get(action.tag)?.abort();
            this.#aborts.delete(action.tag);
            if (action.keep) this.#set({ kind: "pull", tag: action.tag, step: "paused" });
            else this.#drop("pull", action.tag);
            return;
        }
        if (action.kind === "remove") {
            await this.deps.engines?.().unload(action.tag);
            return this.#remove(action.tag);
        }
        if (action.kind === "load") return void (await this.deps.engines?.().load(action.tag, action.settings, action.llama));
        if (action.kind === "unload") return void (await this.deps.engines?.().unload(action.tag));
        if (action.kind === "stop-engine") return void (await this.deps.engines?.().stop());
    }

    /** Stop the Ollama Polaris runs here; the next load or turn starts it again. */
    async stop(): Promise<void> {
        const serve = this.#serve;
        this.#serve = null;
        serve?.kill();
        if (serve) await Promise.race([serve.exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
    }

    /** Install (when needed) and start the runtime. True once it answers. */
    async #installRuntime(): Promise<boolean> {
        if (this.#aborts.has("runtime")) return false;
        if (await this.ensureRunning()) {
            this.#drop("runtime");
            return true;
        }
        const download = this.#download(await this.deps.hardware());
        if (!download) {
            this.#set({ kind: "runtime", step: "failed", code: "unsupported" });
            return false;
        }
        const abort = new AbortController();
        this.#aborts.set("runtime", abort);
        try {
            const free = await this.deps.freeDisk(this.deps.toolRoot);
            // The CUDA build is the largest piece; the margin covers unpacking it.
            if (!diskEnough(free, 4 * GIB)) {
                this.#set({ kind: "runtime", step: "failed", code: "disk" });
                return false;
            }
            this.#set({ kind: "runtime", step: "download" });
            let last = 0;
            const result = await this.deps.install(
                download,
                (received, total, step = "download") => {
                    const now = Date.now();
                    if (step === "download" && now - last < PROGRESS_EVERY_MS) return;
                    last = now;
                    this.#set({ kind: "runtime", step, ...(received !== undefined ? { received } : {}), ...(total !== undefined ? { total } : {}) });
                },
                abort.signal
            );
            if (!result.ok) {
                const known = ["offline", "checksum", "disk", "unsupported", "blocked", "install"] as const;
                this.#set({ kind: "runtime", step: "failed", code: (known as readonly string[]).includes(result.code) ? (result.code as Job["code"]) : "install" });
                return false;
            }
            this.#set({ kind: "runtime", step: "install" });
            if (!(await this.ensureRunning())) {
                this.#set({ kind: "runtime", step: "failed", code: "install" });
                return false;
            }
            this.#set({ kind: "runtime", step: "done" });
            return true;
        } finally {
            this.#aborts.delete("runtime");
        }
    }

    async #pull(tag: string, sizeBytes: number, hub: { sha256: string | null; sizeBytes: number; } | null = null): Promise<void> {
        if (this.#aborts.has(tag)) return;
        const free = await this.deps.freeDisk(this.deps.modelsDir);
        if (!diskEnough(free, sizeBytes)) return this.#set({ kind: "pull", tag, step: "failed", code: "disk" });
        // One click: the runtime first, when there is none.
        if (!(await this.ensureRunning()) && !(await this.#installRuntime())) return this.#set({ kind: "pull", tag, step: "failed", code: "install" });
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
                        // A Hub model is kept only when its weights are the file the Hub lists.
                        if (hub && !weightsMatch(layers, hub)) {
                            await this.deps
                                .fetch(`${OLLAMA_URL}/api/delete`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: tag, name: tag }), redirect: "error" })
                                .catch(() => null);
                            return this.#set({ kind: "pull", tag, step: "failed", code: "checksum" });
                        }
                        this.#set({ kind: "pull", tag, step: "done", ...(hub?.sha256 ? { checked: true } : {}) });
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
        if (await this.ensureRunning()) {
            await this.deps
                .fetch(`${OLLAMA_URL}/api/delete`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: tag, name: tag }), redirect: "error" })
                .catch(() => null);
        }
        this.#drop("pull", tag);
    }

    async #uninstall(withModels: boolean): Promise<void> {
        // llama.cpp reads these models, so it goes first.
        this.deps.engines?.().dispose();
        for (const abort of this.#aborts.values()) abort.abort();
        this.#aborts.clear();
        const serve = this.#serve;
        this.#serve = null;
        serve?.kill();
        if (serve) await Promise.race([serve.exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
        // Only what Polaris itself put here; the person's own Ollama is never touched.
        await rm(join(this.deps.toolRoot, "ollama"), { recursive: true, force: true }).catch(() => undefined);
        if (withModels) await rm(this.deps.modelsDir, { recursive: true, force: true }).catch(() => undefined);
        this.#jobs.splice(0, this.#jobs.length);
        this.deps.changed();
    }
}
