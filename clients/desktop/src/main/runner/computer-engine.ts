/**
 * The engines that run this computer's models (`local-engine` in
 * `docs/runner-protocol.md`): load and unload a model, its load settings, stop
 * everything, and llama.cpp beside Ollama.
 *
 * - llama.cpp runs the same weights Ollama downloaded and checked: the GGUF
 *   blob its manifest names, so nothing is downloaded twice.
 * - Its program is an official llama.cpp release: the build and each file's
 *   SHA-256 arrive from the dashboard, the address is built here, and only
 *   the file names this computer expects are accepted. `installTool` hashes
 *   the download before unpacking and renames the finished directory into
 *   place. Each build has its own directory, so the last one stays for going
 *   back.
 * - `llama-server` listens on 127.0.0.1, on a free port, with a random key in
 *   its environment, started with an argument array and no shell, and killed
 *   with the app.
 * - A newer build is kept only when it loads the model and is not much slower
 *   than the one before it.
 */

import { z } from "zod";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import * as llamaPins from "@toolchain/llama";
import type * as pins from "@toolchain/index";
import type { ServeProcess } from "./model-install";
import * as protocol from "../../../../../dashboard/packages/core/src/runner-protocol";

type State = protocol.LocalEngineState;
type Settings = protocol.ComputerLoadSettings;
type Engine = protocol.ComputerEngine;
type Reason = protocol.EngineReason;

const OLLAMA_URL = "http://127.0.0.1:11434";
/** A model on a slow disk can take minutes. */
const LOAD_WAIT_MS = 4 * 60_000;
const ASK_MS = 3 * 60_000;
const PROBE_MS = 2000;
const DEFAULT_KEEP_ALIVE_MINUTES = 5;
/** llama.cpp has to be this much faster than Ollama for `auto` to take it. */
const FASTER_BY = 1.1;
const MEASURE_PROMPT = "Write a short description of how a lighthouse works.";
const MEASURE_TOKENS = 64;
const MODEL_LAYER = "application/vnd.ollama.image.model";
/** Layers whose model llama.cpp would run without them. */
const EXTRA_LAYERS = /image\.(projector|adapter)$/;

const storedSchema = z.object({
    build: z.string().regex(protocol.LLAMA_BUILD_TAG).optional(),
    device: z.enum(["cuda", "vulkan", "metal", "cpu"]).optional(),
    bad: z.array(z.string().regex(protocol.LLAMA_BUILD_TAG)).max(20).default([]),
    settings: protocol.localEngineSchema.shape.settings.default([]),
    speeds: protocol.localEngineSchema.shape.speeds.default([])
});
type Stored = z.infer<typeof storedSchema>;

export interface EngineProcess extends ServeProcess {
    /** What it has written so far, newest last and bounded. */
    output?(): string;
}

export interface EngineDeps {
    readonly platform: string;
    readonly arch: string;
    /** `<userData>/toolchain`. */
    readonly toolRoot: string;
    /** Where Ollama keeps models: the managed directory, then the person's own. */
    readonly modelsDirs: readonly string[];
    readonly fetch: typeof fetch;
    readonly install: (root: string, item: pins.ToolchainDownload) => Promise<{ ok: boolean; }>;
    readonly spawn: (file: string, args: readonly string[], env: Record<string, string>) => EngineProcess;
    readonly freePort: () => Promise<number>;
    readonly gpuVendors: () => Promise<readonly string[]>;
    /** The Ollama beside it (`LocalInstaller`). */
    readonly ollama: { ensureRunning(): Promise<boolean>; stop(): Promise<void>; };
    readonly read: (file: string) => Promise<string | null>;
    readonly write: (file: string, text: string) => Promise<void>;
    readonly exists: (file: string) => boolean;
    readonly remove: (dir: string) => Promise<void>;
    readonly list: (dir: string) => Promise<string[]>;
    readonly stateFile: string;
    readonly changed: () => void;
    readonly sleep?: (ms: number) => Promise<void>;
}

/** Where a turn is sent instead of Ollama. */
export interface EngineRoute {
    readonly url: string;
    readonly key: string;
}

/** The manifest Ollama keeps for `tag`, as path parts under its models directory, or null. Pure. */
export function manifestParts(tag: string): string[] | null {
    const parts = tag.split("/");
    const host = parts.length > 1 && parts[0]!.includes(".") ? parts.shift()! : "registry.ollama.ai";
    if (parts.length === 1) parts.unshift("library");
    const [name, version = "latest", ...rest] = parts.pop()!.split(":");
    const all = [host, ...parts, name ?? "", version];
    if (rest.length > 0 || all.some((part) => !part || part === "." || part === ".." || part.includes("\\"))) return null;
    return ["manifests", ...all];
}

/** The weights' blob name a manifest names, or null when llama.cpp would not run all of it. Pure. */
export function weightsBlob(manifest: string): string | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(manifest);
    } catch {
        return null;
    }
    const layers = (parsed as { layers?: unknown; } | null)?.layers;
    if (!Array.isArray(layers)) return null;
    const typed = layers as { mediaType?: unknown; digest?: unknown; }[];
    if (typed.some((layer) => EXTRA_LAYERS.test(String(layer?.mediaType)))) return null;
    const weights = typed.filter((layer) => layer?.mediaType === MODEL_LAYER);
    const digest = weights.length === 1 ? weights[0]!.digest : null;
    return typeof digest === "string" && /^sha256:[0-9a-f]{64}$/.test(digest) ? digest.replace(":", "-") : null;
}

/** Which engine a model runs on, and why. Pure. */
export function chooseEngine(settings: Settings, speeds: State["speeds"], tag: string, readable: boolean): { engine: Engine; reason: Reason; } {
    if (settings.engine === "ollama") return { engine: "ollama", reason: "chosen" };
    if (!readable) return { engine: "ollama", reason: "unreadable" };
    if (settings.engine === "llamacpp") return { engine: "llamacpp", reason: "chosen" };
    const speed = (engine: Engine) => speeds.find((entry) => entry.tag === tag && entry.engine === engine)?.tokensPerSecond;
    const llama = speed("llamacpp");
    const ollama = speed("ollama");
    return llama && ollama && llama > ollama * FASTER_BY ? { engine: "llamacpp", reason: "faster" } : { engine: "ollama", reason: "default" };
}

/** The memory llama.cpp says it took, from what it wrote while loading. Pure. */
export function bufferBytes(output: string): number | undefined {
    let mib = 0;
    for (const found of output.matchAll(/buffer size\s*=\s*([\d.]+) MiB/g)) mib += Number(found[1]);
    return mib > 0 ? Math.round(mib * 1024 * 1024) : undefined;
}

/** The flags one load starts with (`tools/server/README.md`). Pure. */
export function llamaArguments(file: string, tag: string, port: number, settings: Pick<Settings, "contextLength" | "gpuLayers">): string[] {
    return [
        "--model", file,
        "--alias", tag,
        "--host", "127.0.0.1",
        "--port", String(port),
        "--jinja",
        ...(settings.contextLength ? ["--ctx-size", String(settings.contextLength)] : []),
        ...(settings.gpuLayers !== undefined ? ["--n-gpu-layers", String(settings.gpuLayers)] : [])
    ];
}

interface Instance {
    readonly tag: string;
    readonly child: EngineProcess;
    readonly url: string;
    readonly key: string;
    readonly context: number | undefined;
    readonly reason: Reason;
}

export class ComputerEngines {
    #stored: Stored = { bad: [], settings: [], speeds: [] };
    #loadedStore = false;
    #instance: Instance | null = null;
    #idle: ReturnType<typeof setTimeout> | null = null;
    #queue: Promise<unknown> = Promise.resolve();
    #loading: State["loading"];
    #stopped = false;
    /** The reason each model on Ollama was put there. */
    readonly #reasons = new Map<string, Reason>();

    constructor(private readonly deps: EngineDeps) {}

    get stopped(): boolean {
        return this.#stopped;
    }

    async #store(): Promise<Stored> {
        if (this.#loadedStore) return this.#stored;
        const text = await this.deps.read(this.deps.stateFile);
        try {
            const parsed = storedSchema.safeParse(JSON.parse(text ?? "{}"));
            if (parsed.success) this.#stored = parsed.data;
        } catch {
            // A half-written file is a fresh start.
        }
        this.#loadedStore = true;
        return this.#stored;
    }

    async #save(patch: Partial<Stored>): Promise<void> {
        this.#stored = { ...(await this.#store()), ...patch };
        await this.deps.write(this.deps.stateFile, JSON.stringify(this.#stored)).catch(() => undefined);
    }

    async settingsFor(tag: string): Promise<Settings> {
        const found = (await this.#store()).settings.find((entry) => entry.tag === tag);
        if (!found) return { engine: "auto" };
        const { tag: _tag, ...settings } = found;
        return settings;
    }

    async #blob(tag: string): Promise<string | null> {
        const parts = manifestParts(tag);
        if (!parts) return null;
        for (const dir of this.deps.modelsDirs) {
            const manifest = await this.deps.read(join(dir, ...parts));
            const blob = manifest ? weightsBlob(manifest) : null;
            if (blob && this.deps.exists(join(dir, "blobs", blob))) return join(dir, "blobs", blob);
        }
        return null;
    }

    /** One step at a time: two loads would fight over memory. */
    #next<T>(step: () => Promise<T>): Promise<T> {
        const run = this.#queue.then(step, step);
        this.#queue = run.catch(() => undefined);
        return run;
    }

    #step(tag: string, step: NonNullable<State["loading"]>["step"] | null): void {
        this.#loading = step ? { tag, step } : undefined;
        this.deps.changed();
    }

    #buildRoot(build: string, device: string): string {
        return join(this.deps.toolRoot, "llama-builds", `${build}-${device}`);
    }

    #program(build: string, device: string): { dir: string; file: string; } | null {
        const dir = join(this.#buildRoot(build, device), "llama", build);
        if (!this.deps.exists(join(dir, ".polaris-ready"))) return null;
        const name = this.deps.platform === "win32" ? "llama-server.exe" : "llama-server";
        const file = [join(dir, name), join(dir, "bin", name), join(dir, "build", "bin", name)].find((path) => this.deps.exists(path));
        return file ? { dir, file } : null;
    }

    /** Install one way of running an offered build. */
    async #installVariant(offer: protocol.LlamaOffer, variant: protocol.LlamaOffer["variants"][number]): Promise<boolean> {
        const expected = llamaPins.llamaCandidates(offer.build, this.deps.platform, this.deps.arch, await this.deps.gpuVendors());
        const names = variant.files.map((file) => file.name);
        if (!expected.some((candidate) => candidate.device === variant.device && candidate.files.join() === names.join())) return false;
        const [first, ...extras] = variant.files;
        const result = await this.deps.install(this.#buildRoot(offer.build, variant.device), {
            tool: "llama" as pins.ToolchainTool,
            version: offer.build,
            url: llamaPins.llamaFileUrl(offer.build, first!.name),
            archive: "tar",
            sha256: first!.sha256,
            binDirs: [],
            command: this.deps.platform === "win32" ? "llama-server.exe" : "llama-server",
            ...(extras.length > 0 ? { extras: extras.map((file) => ({ url: llamaPins.llamaFileUrl(offer.build, file.name), sha256: file.sha256 })) } : {})
        });
        return result.ok;
    }

    #killInstance(): void {
        if (this.#idle) clearTimeout(this.#idle);
        this.#idle = null;
        this.#instance?.child.kill();
        this.#instance = null;
    }

    async #start(build: string, device: string, tag: string, file: string, settings: Settings, reason: Reason): Promise<Instance | null> {
        const program = this.#program(build, device);
        if (!program) return null;
        this.#killInstance();
        const port = await this.deps.freePort();
        const key = randomBytes(24).toString("base64url");
        const env: Record<string, string> = {};
        for (const [name, value] of Object.entries(process.env)) if (value !== undefined) env[name] = value;
        env.LLAMA_API_KEY = key;
        if (this.deps.platform === "linux") {
            const inside = (await this.deps.list(program.dir)).map((entry) => join(program.dir, entry));
            env.LD_LIBRARY_PATH = [program.dir, ...inside, env.LD_LIBRARY_PATH].filter(Boolean).join(":");
        }
        const child = this.deps.spawn(program.file, llamaArguments(file, tag, port, settings), env);
        let exited = false;
        const instance: Instance = { tag, child, key, url: `http://127.0.0.1:${port}`, context: settings.contextLength, reason };
        void child.exited.then(() => {
            exited = true;
            if (this.#instance === instance) this.#instance = null;
            this.deps.changed();
        });
        const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
        for (let waited = 0; waited < LOAD_WAIT_MS && !exited; waited += 500) {
            const healthy = await this.deps
                .fetch(`${instance.url}/health`, { signal: AbortSignal.timeout(PROBE_MS), redirect: "error" })
                .then((answer) => answer.ok, () => false);
            if (healthy) {
                this.#instance = instance;
                return instance;
            }
            await sleep(500);
        }
        child.kill();
        return null;
    }

    async #post(url: string, body: unknown, key?: string): Promise<Record<string, unknown> | null> {
        try {
            const answer = await this.deps.fetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(ASK_MS),
                redirect: "error"
            });
            return answer.ok ? ((await answer.json()) as Record<string, unknown>) : null;
        } catch {
            return null;
        }
    }

    async #keepSpeed(speed: State["speeds"][number]): Promise<void> {
        const others = (await this.#store()).speeds.filter((entry) => entry.tag !== speed.tag || entry.engine !== speed.engine);
        await this.#save({ speeds: [...others, speed].slice(-protocol.LOCAL_ENGINE_LIMITS.models) });
    }

    /** One fixed request, timed by llama-server itself. Null when it cannot answer. */
    async #measureLlama(instance: Instance, build: string): Promise<State["speeds"][number] | null> {
        const body = await this.#post(`${instance.url}/completion`, { prompt: MEASURE_PROMPT, n_predict: MEASURE_TOKENS, cache_prompt: false }, instance.key);
        const timings = body?.timings as { predicted_per_second?: unknown; prompt_ms?: unknown; } | undefined;
        if (typeof timings?.predicted_per_second !== "number" || !(timings.predicted_per_second > 0)) return null;
        const memory = bufferBytes(instance.child.output?.() ?? "");
        return {
            tag: instance.tag,
            engine: "llamacpp",
            build,
            tokensPerSecond: Math.round(timings.predicted_per_second * 10) / 10,
            ttftMs: Math.round(Number(timings.prompt_ms) || 0),
            ...(memory ? { memoryBytes: memory } : {})
        };
    }

    /** llama.cpp holding `tag`, on the offered build when it passes, else on the last good one. */
    async #loadLlama(tag: string, file: string, settings: Settings, reason: Reason, offer?: protocol.LlamaOffer): Promise<boolean> {
        const stored = await this.#store();
        const current = stored.build && stored.device && this.#program(stored.build, stored.device) ? { build: stored.build, device: stored.device } : null;
        const before = stored.speeds.find((entry) => entry.tag === tag && entry.engine === "llamacpp");
        if (offer && !stored.bad.includes(offer.build) && offer.build !== current?.build) {
            this.#step(tag, "download");
            // Set when a download failed: that says nothing about the build.
            let unfetched = false;
            for (const variant of offer.variants) {
                if (!(await this.#installVariant(offer, variant))) {
                    unfetched = true;
                    continue;
                }
                this.#step(tag, "load");
                const instance = await this.#start(offer.build, variant.device, tag, file, settings, reason);
                if (!instance) continue;
                const speed = await this.#measureLlama(instance, offer.build);
                const slower = current && before && speed && speed.tokensPerSecond < before.tokensPerSecond * offer.slowerThan;
                if (!speed || slower) continue;
                await this.#save({ build: offer.build, device: variant.device });
                await this.#keepSpeed(speed);
                await this.#prune([`${offer.build}-${variant.device}`, ...(current ? [`${current.build}-${current.device}`] : [])]);
                return true;
            }
            this.#killInstance();
            // Blamed only when the last one does load the same model.
            if (current) {
                this.#step(tag, "load");
                const back = await this.#start(current.build, current.device, tag, file, settings, reason);
                if (back && !unfetched) await this.#save({ bad: [...stored.bad, offer.build].slice(-20) });
                return back !== null;
            }
        }
        if (!current) return false;
        this.#step(tag, "load");
        const instance = await this.#start(current.build, current.device, tag, file, settings, reason);
        if (!instance) return false;
        const speed = await this.#measureLlama(instance, current.build);
        if (speed) await this.#keepSpeed(speed);
        return true;
    }

    /** The build in use and the one before it are kept; older ones go. */
    async #prune(keep: readonly string[]): Promise<void> {
        const root = join(this.deps.toolRoot, "llama-builds");
        for (const entry of await this.deps.list(root)) {
            if (!keep.includes(entry)) await this.deps.remove(join(root, entry)).catch(() => undefined);
        }
    }

    async #ps(): Promise<{ name: string; size?: number; context_length?: number; }[]> {
        try {
            const answer = await this.deps.fetch(`${OLLAMA_URL}/api/ps`, { signal: AbortSignal.timeout(PROBE_MS), redirect: "error" });
            const body = answer.ok ? ((await answer.json()) as { models?: unknown; }) : null;
            return Array.isArray(body?.models) ? (body.models as { name: string; size?: number; context_length?: number; }[]).filter((model) => typeof model?.name === "string") : [];
        } catch {
            return [];
        }
    }

    async #loadOllama(tag: string, settings: Settings): Promise<boolean> {
        if (!(await this.deps.ollama.ensureRunning())) return false;
        this.#step(tag, "load");
        const body = {
            model: tag,
            stream: false,
            keep_alive: keepAliveOf(settings),
            options: { ...(settings.contextLength ? { num_ctx: settings.contextLength } : {}), ...(settings.gpuLayers !== undefined ? { num_gpu: settings.gpuLayers } : {}) }
        };
        // An empty prompt loads the model and answers nothing.
        if (!(await this.#post(`${OLLAMA_URL}/api/generate`, body))) return false;
        const answer = await this.#post(`${OLLAMA_URL}/api/generate`, { ...body, prompt: MEASURE_PROMPT, options: { ...body.options, num_predict: MEASURE_TOKENS } });
        const count = Number(answer?.eval_count);
        const nanos = Number(answer?.eval_duration);
        if (count > 0 && nanos > 0) {
            const memory = (await this.#ps()).find((model) => model.name === tag)?.size;
            await this.#keepSpeed({
                tag,
                engine: "ollama",
                tokensPerSecond: Math.round((count / (nanos / 1e9)) * 10) / 10,
                ttftMs: Math.round((Number(answer?.prompt_eval_duration) || 0) / 1e6),
                ...(typeof memory === "number" && memory > 0 ? { memoryBytes: memory } : {})
            });
        }
        return true;
    }

    #touch(settings: Settings): void {
        if (this.#idle) clearTimeout(this.#idle);
        const minutes = settings.keepAliveMinutes ?? DEFAULT_KEEP_ALIVE_MINUTES;
        this.#idle = minutes === 0 ? null : setTimeout(() => {
            this.#killInstance();
            this.deps.changed();
        }, minutes * 60_000);
        this.#idle?.unref?.();
    }

    /** `local.install` `load`: keep the settings, then load on the engine they choose. */
    load(tag: string, settings: Settings, offer?: protocol.LlamaOffer): Promise<boolean> {
        return this.#next(async () => {
            const others = (await this.#store()).settings.filter((entry) => entry.tag !== tag);
            await this.#save({ settings: [...others, { tag, ...settings }].slice(-protocol.LOCAL_ENGINE_LIMITS.models) });
            this.#stopped = false;
            this.#step(tag, "load");
            const blob = await this.#blob(tag);
            let { engine, reason } = chooseEngine(settings, (await this.#store()).speeds, tag, blob !== null);
            if (engine === "llamacpp") {
                await this.#unloadOllama(tag);
                if (await this.#loadLlama(tag, blob!, settings, reason, offer)) {
                    this.#touch(settings);
                    this.#step(tag, null);
                    return true;
                }
                reason = "failed";
            }
            if (this.#instance?.tag === tag) this.#killInstance();
            this.#reasons.set(tag, reason);
            const ok = await this.#loadOllama(tag, settings);
            this.#step(tag, ok ? null : "failed");
            return ok;
        });
    }

    /**
     * Where a turn on `tag` goes: llama.cpp when it is its engine (started, or
     * started again with room for `context`), else null and Ollama answers.
     */
    route(tag: string, context?: number): Promise<EngineRoute | null> {
        return this.#next(async () => {
            this.#stopped = false;
            const settings = await this.settingsFor(tag);
            const stored = await this.#store();
            const blob = settings.engine === "ollama" ? null : await this.#blob(tag);
            const { engine, reason } = chooseEngine(settings, stored.speeds, tag, blob !== null);
            if (engine !== "llamacpp") return null;
            const wanted = settings.contextLength ?? context;
            const held = this.#instance;
            if (!held || held.tag !== tag || (wanted !== undefined && (held.context ?? 0) < wanted)) {
                const loaded = await this.#loadLlama(tag, blob!, { ...settings, ...(wanted ? { contextLength: wanted } : {}) }, reason);
                this.#step(tag, null);
                if (!loaded) return null;
            }
            this.#touch(settings);
            return { url: this.#instance!.url, key: this.#instance!.key };
        });
    }

    async #unloadOllama(tag: string): Promise<void> {
        if ((await this.#ps()).some((model) => model.name === tag)) await this.#post(`${OLLAMA_URL}/api/generate`, { model: tag, keep_alive: 0, stream: false });
    }

    unload(tag: string): Promise<void> {
        return this.#next(async () => {
            if (this.#instance?.tag === tag) this.#killInstance();
            await this.#unloadOllama(tag);
            this.#loading = undefined;
            this.deps.changed();
        });
    }

    /** Frees the memory: every model, llama.cpp, and the Ollama Polaris runs. */
    stop(): Promise<void> {
        return this.#next(async () => {
            this.#killInstance();
            for (const model of await this.#ps()) await this.#post(`${OLLAMA_URL}/api/generate`, { model: model.name, keep_alive: 0, stream: false });
            await this.deps.ollama.stop();
            this.#stopped = true;
            this.#loading = undefined;
            this.deps.changed();
        });
    }

    async snapshot(): Promise<State> {
        const stored = await this.#store();
        const instance = this.#instance;
        const speed = instance ? stored.speeds.find((entry) => entry.tag === instance.tag && entry.engine === "llamacpp") : undefined;
        const loaded: State["loaded"] = [
            ...(instance ? [{ tag: instance.tag, engine: "llamacpp" as const, reason: instance.reason, ...(speed?.memoryBytes ? { memoryBytes: speed.memoryBytes } : {}), ...(instance.context ? { contextLength: instance.context } : {}) }] : []),
            ...(await this.#ps()).map((model) => ({
                tag: model.name,
                engine: "ollama" as const,
                reason: this.#reasons.get(model.name) ?? ("default" as const),
                ...(model.size ? { memoryBytes: model.size } : {}),
                ...(model.context_length ? { contextLength: model.context_length } : {})
            }))
        ].slice(0, protocol.LOCAL_ENGINE_LIMITS.loaded);
        const state = {
            stopped: this.#stopped,
            loaded,
            llama: { ...(stored.build ? { build: stored.build } : {}), bad: stored.bad },
            ...(this.#loading ? { loading: this.#loading } : {}),
            settings: stored.settings,
            speeds: stored.speeds
        };
        // A name Ollama reports in a shape the dashboard cannot read costs the list, not the frame.
        const read = protocol.localEngineSchema.safeParse(state);
        return read.success ? read.data : { ...state, loaded: [] };
    }

    dispose(): void {
        this.#killInstance();
    }
}

/** Ollama's `keep_alive` for the settings: minutes, or -1 to stay loaded. Pure. */
export function keepAliveOf(settings: Pick<Settings, "keepAliveMinutes">): string | number {
    const minutes = settings.keepAliveMinutes ?? DEFAULT_KEEP_ALIVE_MINUTES;
    return minutes === 0 ? -1 : `${minutes}m`;
}
