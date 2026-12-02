/**
 * The models on the deployment's model servers as LM Studio's "My models" and
 * developer tab show them: what is downloaded and how much disk it takes, what
 * is loaded and how much memory and GPU memory it holds, until when, how fast
 * it answers; each model's settings, applied as an Ollama profile; loading and
 * unloading; the idle time after which a model is let go; and the server's own
 * settings (flash attention, KV cache type, models held at once).
 *
 * A model an administrator sets to run on llama.cpp is loaded, answered and
 * let go through a `llama-server` of its own instead (`llama.ts`); this module
 * decides which engine each step goes to.
 *
 * Every request rides the model server's own transport (`engineFetch`): its
 * port is on a private address only, reached over SSH on another server.
 *
 * Server-only.
 */

import { prisma, type Prisma } from "@polaris/db";
import * as core from "@polaris/core";
import * as rows from "@/lib/polar/server-models/rows";
import { engineFetch } from "@/lib/polar/server-models/transport";
import { engineOn, listEngines, serverHardwareOf, type EngineRow } from "@/lib/polar/server-models/service";
import * as fit from "./fit";
import * as params from "./params";
import { profileFor } from "./profile";
import { keepAlivePlan, readExpiry } from "./ttl";
import { meterStream, SAMPLES_KEPT, summarize, type AnswerSample } from "./stats";
import { isHfRef } from "./hf";
import * as la from "./llama-args";
import type * as llamaTypes from "./llama";
import type * as servingTypes from "./serving";
import type * as snapshotsTypes from "./snapshots";
import { isSnapshotRef, readSnapshotRef } from "./snapshot-ref";
import * as sa from "./serving-args";

const READ_TIMEOUT_MS = 8_000;
/** A load reads gigabytes from disk; Ollama answers once it is in memory. */
const LOAD_TIMEOUT_MS = 10 * 60_000;
const CREATE_TIMEOUT_MS = 60_000;
const PS_FRESH_MS = 5_000;
const SETTINGS_FRESH_MS = 15_000;
const SWEEP_EVERY_MS = 15_000;

export type RuntimeRefusal =
    | "absent"
    | "unreachable"
    | "unknown-model"
    | "too-large"
    | "invalid"
    | "not-gguf"
    | "unverified"
    | "draft"
    | "ports"
    | "not-downloaded"
    | sa.ServingRefusal;

/** The llama.cpp half, loaded only where a step needs it: it reaches the deploy ports. */
const llama = (): Promise<typeof llamaTypes> => import("./llama");
/** The vLLM and SGLang half, and their snapshots: loaded the same way. */
const serving = (): Promise<typeof servingTypes> => import("./serving");
const snapshots = (): Promise<typeof snapshotsTypes> => import("./snapshots");

/** The engine a model runs on: a snapshot only ever on vLLM or SGLang, vLLM unless set. Pure. */
export function engineFor(tag: string, setting: Pick<SettingRow, "engine"> | null | undefined): params.Engine {
    const engine = setting?.engine ?? "ollama";
    if (isSnapshotRef(tag)) return params.isServingEngine(engine) ? engine : "vllm";
    return params.isServingEngine(engine) ? "ollama" : engine;
}

/** Whether an engine answers through a runner of its own rather than the server's Ollama. Pure. */
const ownRunner = (engine: params.Engine): boolean => engine === "llamacpp" || params.isServingEngine(engine);

// ---- in-memory state, kept across hot reloads --------------------------------

interface ShowInfo {
    readonly capabilities: readonly string[];
    readonly shape: fit.ModelShape | null;
    readonly layers: number | null;
    readonly trainedContext: number | null;
    readonly paramsB: number | null;
    /** `general.architecture` and the vocabulary size, for pairing a draft model. */
    readonly architecture: string | null;
    readonly vocab: number | null;
    /** The weights are a Hub GGUF file llama.cpp may read (`ggufFilesOf`). */
    readonly gguf: boolean;
}

interface PsEntry {
    readonly name: string;
    readonly sizeBytes: number;
    readonly vramBytes: number;
    readonly expiresAt: number | null;
    readonly contextLength: number | null;
}

interface Registry {
    show: Map<string, ShowInfo>;
    ps: Map<string, { at: number; models: PsEntry[] }>;
    stats: Map<string, AnswerSample[]>;
    used: Map<string, Map<string, number>>;
    loading: Map<string, number>;
    settings: Map<string, { at: number; rows: SettingRow[] }>;
    swept: Map<string, number>;
}

const REGISTRY = Symbol.for("polaris.polar.local-models.runtime");

function registry(): Registry {
    const holder = globalThis as { [REGISTRY]?: Registry };
    holder[REGISTRY] ??= {
        show: new Map(),
        ps: new Map(),
        stats: new Map(),
        used: new Map(),
        loading: new Map(),
        settings: new Map(),
        swept: new Map()
    };
    return holder[REGISTRY];
}

const key = (engineId: string, tag: string) => `${engineId}\n${tag}`;

/** Forget everything held in memory. For tests. */
export function resetRuntimeState(): void {
    const holder = globalThis as { [REGISTRY]?: Registry };
    delete holder[REGISTRY];
}

// ---- reading the model server ----------------------------------------------------

async function engineJson(engineId: string, path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<unknown> {
    const { timeoutMs = READ_TIMEOUT_MS, ...rest } = init;
    const response = await engineFetch(engineId)(`http://engine${path}`, {
        ...rest,
        headers: { "content-type": "application/json", ...(rest.headers ?? {}) },
        signal: rest.signal ?? AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error(`model server answered ${response.status}`);
    const text = await response.text();
    return text ? (JSON.parse(text) as unknown) : {};
}

export interface InstalledModel {
    readonly tag: string;
    readonly sizeBytes: number;
    readonly modifiedAt: string | null;
    readonly quant: string | null;
    readonly family: string | null;
    readonly parameterSize: string | null;
}

const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);
const text = (value: unknown, max = 60): string | null => (typeof value === "string" && value ? value.slice(0, max) : null);

/** `GET /api/tags` with each model's size and details; profiles apart. Pure. */
export function readInstalled(body: unknown): { models: InstalledModel[]; profiles: string[] } {
    const list = (body as { models?: unknown } | null)?.models;
    if (!Array.isArray(list)) return { models: [], profiles: [] };
    const models: InstalledModel[] = [];
    const profiles: string[] = [];
    for (const raw of list.slice(0, 1000)) {
        const entry = (raw ?? {}) as { name?: unknown; size?: unknown; modified_at?: unknown; details?: unknown };
        if (!rows.isModelTag(entry.name)) continue;
        if (rows.isProfileTag(entry.name)) {
            profiles.push(entry.name);
            continue;
        }
        const details = (entry.details ?? {}) as { quantization_level?: unknown; family?: unknown; parameter_size?: unknown };
        models.push({
            tag: entry.name,
            sizeBytes: num(entry.size),
            modifiedAt: text(entry.modified_at, 40),
            quant: text(details.quantization_level, 20),
            family: text(details.family, 40),
            parameterSize: text(details.parameter_size, 20)
        });
    }
    return { models, profiles };
}

/** `GET /api/ps`: the loaded models. Pure. */
export function readLoaded(body: unknown, now: number): PsEntry[] {
    const list = (body as { models?: unknown } | null)?.models;
    if (!Array.isArray(list)) return [];
    return list.slice(0, 64).flatMap((raw) => {
        const entry = (raw ?? {}) as { name?: unknown; model?: unknown; size?: unknown; size_vram?: unknown; expires_at?: unknown; context_length?: unknown };
        const name = typeof entry.name === "string" ? entry.name : typeof entry.model === "string" ? entry.model : null;
        if (!rows.isModelTag(name)) return [];
        return [
            {
                name,
                sizeBytes: num(entry.size),
                vramBytes: num(entry.size_vram),
                expiresAt: readExpiry(entry.expires_at, now),
                contextLength: num(entry.context_length) || null
            }
        ];
    });
}

async function loadedOn(engineId: string, fresh = false): Promise<PsEntry[]> {
    const state = registry();
    const held = state.ps.get(engineId);
    const now = Date.now();
    if (!fresh && held && now - held.at < PS_FRESH_MS) return held.models;
    const models = readLoaded(await engineJson(engineId, "/api/ps"), now);
    state.ps.set(engineId, { at: now, models });
    return models;
}

/** One model's capabilities and shape (`/api/show`), read once and kept. */
async function showOf(engineId: string, tag: string): Promise<ShowInfo | null> {
    const state = registry();
    const held = state.show.get(key(engineId, tag));
    if (held) return held;
    try {
        const body = (await engineJson(engineId, "/api/show", { method: "POST", body: JSON.stringify({ model: tag }) })) as {
            capabilities?: unknown;
            model_info?: unknown;
            modelfile?: unknown;
        };
        const capabilities = Array.isArray(body.capabilities) ? body.capabilities.filter((entry): entry is string => typeof entry === "string").slice(0, 20) : [];
        const info: ShowInfo = {
            capabilities,
            ...fit.shapeFromModelInfo(body.model_info),
            ...la.vocabOf(body.model_info),
            gguf: isHfRef(tag) && la.ggufFilesOf(body.modelfile) !== null
        };
        state.show.set(key(engineId, tag), info);
        return info;
    } catch {
        return null;
    }
}

function forgetShow(engineId: string, tag: string): void {
    registry().show.delete(key(engineId, tag));
}

// ---- settings ---------------------------------------------------------------------

export interface SettingRow {
    readonly tag: string;
    readonly offered: boolean;
    readonly loadOnDemand: boolean;
    readonly idleMinutes: number;
    readonly load: params.LoadParams;
    readonly inference: params.InferenceParams;
    readonly systemPrompt: string;
    readonly profileTag: string | null;
    readonly engine: params.Engine;
}

const SETTING_SELECT = {
    tag: true,
    offered: true,
    loadOnDemand: true,
    idleMinutes: true,
    load: true,
    inference: true,
    systemPrompt: true,
    profileTag: true,
    engine: true
} as const;

/** Every model's settings on one engine, read at most every few seconds. */
export async function settingsOf(engineId: string, fresh = false): Promise<SettingRow[]> {
    const state = registry();
    const held = state.settings.get(engineId);
    if (!fresh && held && Date.now() - held.at < SETTINGS_FRESH_MS) return held.rows;
    const found = await prisma.polarServerModelSetting.findMany({ where: { engineId }, select: SETTING_SELECT, take: 1000 });
    const list = found.map((row) => ({
        tag: row.tag,
        offered: row.offered,
        loadOnDemand: row.loadOnDemand,
        idleMinutes: row.idleMinutes,
        load: params.readLoadParams(row.load),
        inference: params.readInference(row.inference),
        systemPrompt: row.systemPrompt,
        profileTag: row.profileTag && rows.isProfileTag(row.profileTag) ? row.profileTag : null,
        engine: engineFor(row.tag, { engine: params.engineOf(row.engine) })
    }));
    state.settings.set(engineId, { at: Date.now(), rows: list });
    return list;
}

function forgetSettings(engineId: string): void {
    registry().settings.delete(engineId);
}

export type SettingInput = params.ModelSettingInput;

export interface SaveResult {
    readonly notes: readonly fit.ClampNote[];
    readonly ignored: readonly params.LoadKey[];
}

async function deleteProfile(engineId: string, tag: string): Promise<void> {
    await engineFetch(engineId)("http://engine/api/delete", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: tag }),
        signal: AbortSignal.timeout(READ_TIMEOUT_MS)
    }).catch(() => null);
}

/**
 * One model's settings, saved and applied: the load settings clamped to the
 * model and the server, the profile for them created on the server before the
 * row names it, and the profile they replace deleted. A server that does not
 * answer saves nothing, so a row never names a profile that does not exist.
 */
export async function saveModelSetting(actorId: string, serverId: string, tag: string, input: SettingInput): Promise<SaveResult | RuntimeRefusal> {
    const engine = await engineOn(serverId);
    if (!engine || engine.status !== "running") return "absent";
    if (!rows.isModelTag(tag) || rows.isProfileTag(tag)) return "unknown-model";
    if (isSnapshotRef(tag)) return saveSnapshotSetting(actorId, engine, serverId, tag, input);
    // vLLM and SGLang run safetensors snapshots, never Ollama's GGUF files.
    if (input.engine && params.isServingEngine(input.engine)) return "invalid";
    let installed: InstalledModel[];
    try {
        installed = readInstalled(await engineJson(engine.id, "/api/tags")).models;
    } catch {
        return "unreachable";
    }
    const model = installed.find((entry) => entry.tag === tag);
    if (!model) return "unknown-model";
    const [hardware, show, existing] = await Promise.all([
        serverHardwareOf(serverId),
        showOf(engine.id, tag),
        prisma.polarServerModelSetting.findUnique({ where: { engineId_tag: { engineId: engine.id, tag } }, select: { profileTag: true } })
    ]);
    const server = await engineSettings(engine);
    const engineKind: params.Engine = input.engine ?? "ollama";
    if (engineKind === "llamacpp") {
        // Only a checked Hub file runs on llama.cpp, and only with a draft that may draft for it.
        if (!isHfRef(tag) || !show?.gguf) return "not-gguf";
        const { runnable, draftOptions } = await llama();
        const refusal = await runnable(engine.id, tag);
        if (refusal) return refusal;
        if (input.load.draftModel) {
            const options = await draftOptions(engine.id, tag, installed);
            if (!options.some((option) => option.tag === input.load.draftModel && option.verdict.ok)) return "draft";
        }
    }
    const kvCacheType = engineKind === "llamacpp" ? (input.load.kvCacheType ?? server.kvCacheType) : server.kvCacheType;
    const clamped = fit.clampLoadParams(input.load, {
        hardware,
        trainedContext: show?.trainedContext ?? null,
        layers: show?.layers ?? null,
        fit: { weightsBytes: model.sizeBytes, paramsB: show?.paramsB ?? null, shape: show?.shape ?? null, kvCacheType },
        engine: engineKind
    });
    // llama.cpp reads every setting as a flag and each answer's samplers per
    // request: no Ollama profile is made for a model it runs.
    const plan = engineKind === "ollama" ? profileFor(engine.id, tag, clamped.params, input.inference) : { tag: null, body: null };
    if (plan.body) {
        try {
            await engineJson(engine.id, "/api/create", {
                method: "POST",
                body: JSON.stringify({ ...plan.body, stream: false }),
                timeoutMs: CREATE_TIMEOUT_MS
            });
        } catch {
            return "unreachable";
        }
    }
    const data = {
        offered: input.offered,
        loadOnDemand: input.loadOnDemand,
        idleMinutes: input.idleMinutes,
        load: clamped.params as Prisma.InputJsonValue,
        inference: input.inference as Prisma.InputJsonValue,
        systemPrompt: input.systemPrompt,
        profileTag: plan.tag,
        engine: engineKind,
        appliedAt: new Date(),
        updatedById: actorId
    };
    await prisma.polarServerModelSetting.upsert({
        where: { engineId_tag: { engineId: engine.id, tag } },
        create: { engineId: engine.id, tag, ...data },
        update: data
    });
    forgetSettings(engine.id);
    const previous = existing?.profileTag;
    if (previous && previous !== plan.tag && rows.isProfileTag(previous)) await deleteProfile(engine.id, previous);
    // A running llama-server keeps the flags it started with: it is started
    // again on the new ones, or let go when the model moves back to Ollama.
    const runners = await llama()
        .then((module) => module.runnersOn(engine.id))
        .catch(() => []);
    if (runners.some((runner) => runner.tag === tag)) {
        const module = await llama();
        await module.stopRunner(engine, tag);
        if (engineKind === "llamacpp") {
            await module.startRunner({
                actorId,
                engine,
                tag,
                load: clamped.params,
                server,
                hardware,
                installed,
                onDemand: false
            });
        }
    }
    return { notes: clamped.notes, ignored: params.ignoredLoad(engineKind, clamped.params) };
}

/**
 * One snapshot's settings, saved: the engine is vLLM or SGLang, the context
 * clamped to what fits beside the weights on the cards, and a runner that is
 * up started again on the new ones.
 */
async function saveSnapshotSetting(actorId: string, engine: EngineRow, serverId: string, tag: string, input: SettingInput): Promise<SaveResult | RuntimeRefusal> {
    const kind: params.Engine = input.engine ?? "vllm";
    if (!params.isServingEngine(kind)) return "invalid";
    const model = (await (await snapshots()).snapshotsOn(engine.id)).find((entry) => entry.ref === tag);
    if (!model) return "unknown-model";
    const [hardware, server] = await Promise.all([serverHardwareOf(serverId), engineSettings(engine)]);
    const kvCacheType = input.load.kvCacheType ?? server.kvCacheType;
    const clamped = fit.clampLoadParams(input.load, {
        hardware,
        trainedContext: null,
        layers: null,
        fit: { weightsBytes: model.sizeBytes, paramsB: paramsOfRef(tag), kvCacheType },
        engine: kind
    });
    const data = {
        offered: input.offered,
        loadOnDemand: input.loadOnDemand,
        idleMinutes: input.idleMinutes,
        load: clamped.params as Prisma.InputJsonValue,
        inference: input.inference as Prisma.InputJsonValue,
        systemPrompt: input.systemPrompt,
        profileTag: null,
        engine: kind,
        appliedAt: new Date(),
        updatedById: actorId
    };
    await prisma.polarServerModelSetting.upsert({
        where: { engineId_tag: { engineId: engine.id, tag } },
        create: { engineId: engine.id, tag, ...data },
        update: data
    });
    forgetSettings(engine.id);
    // A running vLLM or SGLang keeps the arguments it started with: it is started again on the new ones.
    const module = await llama();
    if ((await module.runnersOn(engine.id).catch(() => [])).some((runner) => runner.tag === tag)) {
        await module.stopRunner(engine, tag);
        await (await serving()).startServingRunner({ actorId, engine, ref: tag, kind, load: clamped.params, server, onDemand: false });
    }
    return { notes: clamped.notes, ignored: params.ignoredLoad(kind, clamped.params) };
}

/** Parameters, in billions, from a snapshot's repository name, for the KV estimate. Pure. */
export function paramsOfRef(tag: string): number | null {
    const repo = readSnapshotRef(tag)?.repo ?? "";
    const named = /(?:^|[-_.])(\d+(?:\.\d+)?)([bm])(?=[-_.]|$)/i.exec(repo.split("/")[1] ?? "");
    if (!named) return null;
    return named[2]!.toLowerCase() === "m" ? Number(named[1]) / 1000 : Number(named[1]);
}

/** A model's settings and profile gone with it. Called when a model is removed. */
export async function forgetModelSettings(engineId: string, tag: string): Promise<void> {
    // A llama-server reading its file, as the model or as a draft, is taken down first.
    const owner = (await listEngines().catch(() => [])).find((engine) => engine.id === engineId);
    if (owner) await llama().then((module) => module.stopRunnersReading(owner, tag)).catch(() => undefined);
    const row = await prisma.polarServerModelSetting
        .findUnique({ where: { engineId_tag: { engineId, tag } }, select: { profileTag: true } })
        .catch(() => null);
    if (row?.profileTag && rows.isProfileTag(row.profileTag)) await deleteProfile(engineId, row.profileTag);
    await prisma.polarServerModelSetting.deleteMany({ where: { engineId, tag } }).catch(() => undefined);
    // A finished download of it would otherwise still be listed as there.
    await prisma.polarModelDownload.deleteMany({ where: { engineId, ref: tag, phase: "done" } }).catch(() => undefined);
    forgetSettings(engineId);
    forgetShow(engineId, tag);
    registry().stats.delete(key(engineId, tag));
}

// ---- the server's own settings ------------------------------------------------------

async function engineApplication(engine: EngineRow): Promise<string | null> {
    const install = await prisma.installedApp.findUnique({ where: { id: engine.id }, select: { applicationId: true } });
    return install?.applicationId ?? null;
}

/** The server's settings, as its stored variables say, defaults for anything unset. */
export async function engineSettings(engine: EngineRow): Promise<params.EngineSettings> {
    const applicationId = await engineApplication(engine);
    if (!applicationId) return params.DEFAULT_ENGINE_SETTINGS;
    const stored = await prisma.envVar.findMany({
        where: { scopeType: "application", scopeId: applicationId, key: { startsWith: "OLLAMA_" } },
        select: { key: true, value: true, isSecret: true },
        take: 40
    });
    const env: Record<string, string> = {};
    for (const row of stored) if (!row.isSecret && typeof row.value === "string") env[row.key] = row.value;
    return params.readOllamaEnvironment(env);
}

/** Write the server's settings and redeploy it, which unloads every model. */
export async function saveEngineSettings(actorId: string, serverId: string, input: params.EngineSettings): Promise<RuntimeRefusal | null> {
    const engine = await engineOn(serverId);
    if (!engine) return "absent";
    const applicationId = await engineApplication(engine);
    if (!applicationId) return "absent";
    const { setEnvVar } = await import("@/lib/env-var-service");
    const { deployApplication } = await import("@/lib/deploy-service");
    const env = params.ollamaEnvironment(input);
    let first = true;
    for (const [name, value] of Object.entries(env)) {
        await setEnvVar("application", applicationId, engine.ownerId, { key: name, value, isSecret: false }, first);
        first = false;
    }
    await deployApplication(applicationId, engine.ownerId, actorId);
    registry().ps.delete(engine.id);
    return null;
}

/**
 * Start the model server again when it stopped answering: its container
 * exited, the machine rebooted without it, or it hung. A restart of its
 * service, the way Deploy restarts one; its models and settings stay.
 */
export async function restartEngine(serverId: string): Promise<RuntimeRefusal | null> {
    const engine = await engineOn(serverId);
    if (!engine) return "absent";
    const applicationId = await engineApplication(engine);
    if (!applicationId) return "absent";
    const { restartApplication } = await import("@/lib/deploy-service");
    await restartApplication(applicationId, engine.ownerId);
    registry().ps.delete(engine.id);
    return null;
}

// ---- load and unload ------------------------------------------------------------------

/** The name a model answers under on its server: its profile, else itself. */
export async function answerName(engineId: string, tag: string): Promise<string> {
    const setting = (await settingsOf(engineId)).find((row) => row.tag === tag);
    return setting?.profileTag ?? tag;
}

/** The base model a loaded name stands for. Pure. */
export function baseOf(name: string, settings: readonly Pick<SettingRow, "tag" | "profileTag">[]): string {
    return settings.find((row) => row.profileTag === name)?.tag ?? name;
}

/**
 * Load a model with its settings, in the background: the screen reads
 * "loading" until Ollama answers. Refused when the estimate says it cannot
 * fit at all, so a load never pushes the server into swap.
 */
export async function loadModel(serverId: string, tag: string): Promise<RuntimeRefusal | null> {
    const engine = await engineOn(serverId);
    if (!engine || engine.status !== "running") return "absent";
    if (isSnapshotRef(tag)) return loadSnapshot(engine, serverId, tag, null, false);
    let installed: InstalledModel[];
    try {
        installed = readInstalled(await engineJson(engine.id, "/api/tags")).models;
    } catch {
        return "unreachable";
    }
    const model = installed.find((entry) => entry.tag === tag);
    if (!model) return "unknown-model";
    const [hardware, show, settings, engineConfig] = await Promise.all([
        serverHardwareOf(serverId),
        showOf(engine.id, tag),
        settingsOf(engine.id, true),
        engineSettings(engine)
    ]);
    const setting = settings.find((row) => row.tag === tag);
    const onLlama = setting?.engine === "llamacpp";
    if (hardware) {
        const estimate = fit.estimateLoad(
            {
                weightsBytes: model.sizeBytes,
                paramsB: show?.paramsB ?? null,
                shape: show?.shape ?? null,
                context: setting?.load.contextLength ?? core.PLANNED_CONTEXT_TOKENS,
                kvCacheType: onLlama ? (setting?.load.kvCacheType ?? engineConfig.kvCacheType) : engineConfig.kvCacheType
            },
            hardware,
            onLlama ? "llamacpp" : "ollama"
        );
        if (estimate.fit === "no" && estimate.tokensPerSecond === 0) return "too-large";
    }
    if (onLlama && setting) {
        // The same weights twice would hold twice the memory: Ollama's copy goes.
        await unloadFromOllama(engine.id, tag).catch(() => undefined);
        const { startRunner } = await llama();
        return startRunner({ actorId: null, engine, tag, load: setting.load, server: engineConfig, hardware, installed, onDemand: false });
    }
    const name = setting?.profileTag ?? tag;
    const idle = setting?.idleMinutes ?? 0;
    const state = registry();
    state.loading.set(key(engine.id, tag), Date.now());
    void engineJson(engine.id, "/api/generate", {
        method: "POST",
        body: JSON.stringify({ model: name, prompt: "", stream: false, ...(idle > 0 ? { keep_alive: `${idle}m` } : {}) }),
        timeoutMs: LOAD_TIMEOUT_MS
    })
        .catch((error: unknown) => console.warn("polar: a model did not load:", error instanceof Error ? error.message : error))
        .finally(() => {
            state.loading.delete(key(engine.id, tag));
            state.ps.delete(engine.id);
        });
    return null;
}

/**
 * Start a snapshot's runner on vLLM or SGLang, refused when the estimate says
 * it cannot fit on the cards at all: neither engine spills to the processor.
 */
async function loadSnapshot(engine: EngineRow, serverId: string, tag: string, actorId: string | null, onDemand: boolean): Promise<RuntimeRefusal | null> {
    const [model, hardware, settings, server] = await Promise.all([
        snapshots()
            .then((module) => module.snapshotsOn(engine.id))
            .then((list) => list.find((entry) => entry.ref === tag) ?? null),
        serverHardwareOf(serverId),
        settingsOf(engine.id, true),
        engineSettings(engine)
    ]);
    if (!model) return "not-downloaded";
    const setting = settings.find((row) => row.tag === tag) ?? null;
    const kind = engineFor(tag, setting);
    if (!params.isServingEngine(kind)) return "invalid";
    const load = setting?.load ?? {};
    if (hardware) {
        const estimate = fit.estimateLoad(
            {
                weightsBytes: model.sizeBytes,
                paramsB: paramsOfRef(tag),
                context: load.contextLength ?? core.PLANNED_CONTEXT_TOKENS,
                kvCacheType: load.kvCacheType ?? server.kvCacheType
            },
            hardware,
            kind
        );
        if (estimate.fit === "no" && estimate.tokensPerSecond === 0) return "too-large";
    }
    return (await serving()).startServingRunner({ actorId, engine, ref: tag, kind, load, server, onDemand });
}

async function setKeepAlive(engineId: string, name: string, keepAlive: number | string): Promise<void> {
    await engineJson(engineId, "/api/generate", {
        method: "POST",
        body: JSON.stringify({ model: name, prompt: "", stream: false, keep_alive: keepAlive }),
        timeoutMs: LOAD_TIMEOUT_MS
    }).catch(() => undefined);
}

async function unloadFromOllama(engineId: string, tag: string): Promise<void> {
    const loaded = await loadedOn(engineId, true);
    const settings = await settingsOf(engineId);
    const names = loaded.filter((entry) => baseOf(entry.name, settings) === tag).map((entry) => entry.name);
    await Promise.all(names.map((name) => setKeepAlive(engineId, name, 0)));
    registry().ps.delete(engineId);
}

/** Unload a model, under whichever of its names it is loaded, and its llama-server if it has one. */
export async function unloadModel(serverId: string, tag: string): Promise<RuntimeRefusal | null> {
    const engine = await engineOn(serverId);
    if (!engine || engine.status !== "running") return "absent";
    const runners = await llama()
        .then((module) => module.runnersOn(engine.id))
        .catch(() => []);
    if (runners.some((runner) => runner.tag === tag)) {
        const refusal = await (await llama()).stopRunner(engine, tag);
        if (refusal) return refusal;
    }
    if (isSnapshotRef(tag)) return null;
    try {
        await unloadFromOllama(engine.id, tag);
    } catch {
        return "unreachable";
    }
    return null;
}

/** Bring every loaded model's keep-alive in line with its idle time (`ttl.ts`). At most every few seconds per server. */
export async function sweepKeepAlive(engineId: string, now = Date.now()): Promise<void> {
    const state = registry();
    if (now - (state.swept.get(engineId) ?? 0) < SWEEP_EVERY_MS) return;
    state.swept.set(engineId, now);
    try {
        const [loaded, settings] = await Promise.all([loadedOn(engineId), settingsOf(engineId)]);
        const byTag = new Map(settings.map((row) => [row.tag, row]));
        const used = state.used.get(engineId) ?? new Map<string, number>();
        const plan = keepAlivePlan(
            loaded.map((entry) => ({ tag: baseOf(entry.name, settings), expiresAt: entry.expiresAt })),
            byTag,
            used,
            now
        );
        for (const action of plan) {
            const names = loaded.filter((entry) => baseOf(entry.name, settings) === action.tag).map((entry) => entry.name);
            for (const name of names) await setKeepAlive(engineId, name, action.action === "unload" ? 0 : `${action.seconds}s`);
        }
        if (plan.length) state.ps.delete(engineId);
    } catch {
        // A server that does not answer is swept the next time.
    }
    if (settingsHeldOn(engineId).some((row) => ownRunner(row.engine))) {
        try {
            const engine = (await listEngines()).find((entry) => entry.id === engineId);
            if (engine) {
                const [settings, server] = await Promise.all([settingsOf(engineId), engineSettings(engine)]);
                await (await llama()).sweepRunners(engine, settings, state.used.get(engineId) ?? new Map(), server.keepAliveMinutes, now);
            }
        } catch {
            // Swept the next time.
        }
    }
}

/** The settings last read for an engine, without reading them again. */
function settingsHeldOn(engineId: string): readonly SettingRow[] {
    return registry().settings.get(engineId)?.rows ?? [];
}

/** That a model just answered: what its idle time counts from. */
export function markUsed(engineId: string, tag: string, at = Date.now()): void {
    const state = registry();
    const used = state.used.get(engineId) ?? new Map<string, number>();
    used.set(tag, at);
    state.used.set(engineId, used);
}

function recordSample(engineId: string, tag: string, sample: AnswerSample): void {
    const state = registry();
    const list = [...(state.stats.get(key(engineId, tag)) ?? []), sample].slice(-SAMPLES_KEPT);
    state.stats.set(key(engineId, tag), list);
}

// ---- the screen ---------------------------------------------------------------------------

export interface RunnerView {
    readonly state: "starting" | "loading" | "ready" | "failed";
    readonly code: la.RunnerFailure | null;
    readonly draftTag: string | null;
    /** The build it runs: on the processor, or on a card through CUDA, ROCm or Vulkan. */
    readonly variant: la.LlamaVariant;
    /** vLLM or SGLang, for a snapshot's runner; null for llama.cpp's. */
    readonly serving: sa.ServingEngine | null;
    /** Accepted of drafted tokens, 0-1, once the draft model drafted anything. */
    readonly acceptance: number | null;
    readonly draftedTokens: number | null;
    /** What llama-server measures itself, tokens per second. */
    readonly predictedPerSecond: number | null;
    readonly promptPerSecond: number | null;
    /** The flags it was started with, for an administrator. */
    readonly args: readonly string[];
}

export interface DraftChoice {
    readonly tag: string;
    readonly verdict: la.DraftVerdict;
}

export interface ModelRow {
    readonly tag: string;
    readonly sizeBytes: number;
    readonly quant: string | null;
    readonly family: string | null;
    readonly parameterSize: string | null;
    readonly modifiedAt: string | null;
    readonly capabilities: readonly string[];
    readonly trainedContext: number | null;
    readonly setting: SettingRow | null;
    readonly loaded: { readonly sizeBytes: number; readonly vramBytes: number; readonly expiresAt: number | null; readonly contextLength: number | null } | null;
    readonly loading: boolean;
    readonly stats: ReturnType<typeof summarize>;
    readonly estimate: core.FitEstimate | null;
    readonly ignored: readonly params.LoadKey[];
    /** The engine that runs it. */
    readonly engine: params.Engine;
    /** llama.cpp may run it: a checked Hub GGUF file. */
    readonly llamaReady: boolean;
    readonly runner: RunnerView | null;
    /** For an administrator: every other model as its draft, with what the rule says. */
    readonly drafts: readonly DraftChoice[];
    /** A safetensors snapshot, which runs on vLLM or SGLang only. */
    readonly snapshot: boolean;
}

export interface ServerRuntimeView {
    readonly engineId: string;
    readonly running: boolean;
    readonly hardware: core.LocalHardware | null;
    readonly models: readonly ModelRow[];
    readonly modelsBytes: number;
    readonly engine: params.EngineSettings;
    /** A card on the server llama.cpp cannot be given, so it runs on the CPU there. */
    readonly llamaCardUnused: boolean;
    /** Why, when it is something a person can act on (`la.cardUnusedReason`). */
    readonly llamaCardReason: la.CardUnusedReason | null;
    /** Why vLLM and SGLang cannot run on this server, or null when they can. */
    readonly servingRefusal: sa.ServingRefusal | null;
    /** They can split a model across several cards here (the host's update brings it). */
    readonly servingSharedMemory: boolean;
}

/** The draft choices for one model among the others on its server. Pure. */
export function draftChoices(
    model: { tag: string; sizeBytes: number },
    show: Pick<ShowInfo, "architecture" | "vocab" | "gguf"> | null,
    others: readonly { tag: string; sizeBytes: number; show: Pick<ShowInfo, "architecture" | "vocab" | "gguf"> | null }[]
): DraftChoice[] {
    if (!show?.gguf) return [];
    const main: la.DraftFacts = { tag: model.tag, architecture: show.architecture, sizeBytes: model.sizeBytes, vocab: show.vocab, runnable: true };
    return others
        .filter((other) => other.tag !== model.tag && other.sizeBytes < model.sizeBytes && isHfRef(other.tag))
        .slice(0, 40)
        .map((other) => ({
            tag: other.tag,
            verdict: la.draftVerdict(main, {
                tag: other.tag,
                architecture: other.show?.architecture ?? null,
                sizeBytes: other.sizeBytes,
                vocab: other.show?.vocab ?? null,
                runnable: other.show?.gguf ?? false
            })
        }));
}

async function runnerViews(engine: EngineRow, admin: boolean): Promise<Map<string, RunnerView>> {
    const out = new Map<string, RunnerView>();
    let module: typeof llamaTypes;
    let runners: llamaTypes.RunnerRow[];
    try {
        module = await llama();
        runners = await module.runnersOn(engine.id);
    } catch {
        return out;
    }
    await Promise.all(
        runners.map(async (runner) => {
            const status = await module.runnerStatus(engine, runner).catch(() => ({ state: "loading" as const }));
            const metrics = status.state === "ready" ? await module.runnerMetrics(engine.id, runner).catch(() => null) : null;
            out.set(runner.tag, {
                state: status.state,
                code: status.state === "failed" ? status.code : null,
                draftTag: runner.draftTag,
                variant: sa.servingEngineOfImage(runner.image) ? "cuda" : la.variantOfImage(runner.image),
                serving: sa.servingEngineOfImage(runner.image),
                acceptance: metrics?.acceptance ?? null,
                draftedTokens: metrics?.draftedTokens ?? null,
                predictedPerSecond: metrics?.predictedPerSecond ?? null,
                promptPerSecond: metrics?.promptPerSecond ?? null,
                args: admin ? runner.args : []
            });
        })
    );
    return out;
}

/** The context a runner was started with, read back from its flags. Pure. */
export function runnerContext(args: readonly string[]): number | null {
    const at = args.indexOf("--ctx-size");
    const parallel = Number(args[args.indexOf("--parallel") + 1] ?? 1) || 1;
    const value = at >= 0 ? Number(args[at + 1]) : NaN;
    return Number.isFinite(value) && value > 0 ? Math.round(value / parallel) : null;
}

/** Whether a card on this server is left unused by llama.cpp: NVIDIA's, AMD's or Intel's. */
async function cardUnused(engine: EngineRow, hardware: core.LocalHardware | null): Promise<{ unused: boolean; reason: la.CardUnusedReason | null }> {
    const none = { unused: false, reason: null } as const;
    if (!hardware?.gpus.length) return none;
    try {
        const install = await prisma.installedApp.findUnique({ where: { id: engine.id }, select: { targetId: true } });
        const target = install?.targetId
            ? await prisma.deployTarget.findUnique({ where: { id: install.targetId }, select: { kind: true, hostId: true, runtime: true } })
            : null;
        if (!target) return none;
        const placement = await (await llama()).llamaPlacement(target, hardware);
        return { unused: placement.note === "card-unused", reason: placement.reason };
    } catch {
        return none;
    }
}

/** One server's models with what each is doing. `admin` adds the hidden ones and the settings. */
export async function runtimeView(serverId: string, admin: boolean): Promise<ServerRuntimeView | null> {
    const engine = await engineOn(serverId);
    if (!engine) return null;
    const [hardware, settings, engineConfig] = await Promise.all([serverHardwareOf(serverId), settingsOf(engine.id), engineSettings(engine)]);
    const base = { engineId: engine.id, hardware, engine: engineConfig, llamaCardUnused: false, llamaCardReason: null, servingRefusal: "no-nvidia" as const, servingSharedMemory: false };
    if (engine.status !== "running") return { ...base, running: false, models: [], modelsBytes: 0 };
    let installed: InstalledModel[];
    let loaded: PsEntry[];
    try {
        [installed, loaded] = await Promise.all([engineJson(engine.id, "/api/tags").then((body) => readInstalled(body).models), loadedOn(engine.id, true)]);
    } catch {
        return { ...base, running: false, models: [], modelsBytes: 0 };
    }
    void sweepKeepAlive(engine.id);
    const state = registry();
    const byTag = new Map(settings.map((row) => [row.tag, row]));
    const listed = installed.slice(0, 200);
    const [shows, runners, unused, servingMachine, downloaded] = await Promise.all([
        Promise.all(listed.map((model) => showOf(engine.id, model.tag))),
        runnerViews(engine, admin),
        admin ? cardUnused(engine, hardware) : Promise.resolve({ unused: false, reason: null }),
        serving()
            .then((module) => module.servingMachineOf(engine.id))
            .catch(() => null),
        snapshots()
            .then((module) => module.snapshotsOn(engine.id))
            .catch(() => [])
    ]);
    const others = listed.map((model, index) => ({ tag: model.tag, sizeBytes: model.sizeBytes, show: shows[index] ?? null }));
    const models = listed.flatMap((model, index): ModelRow[] => {
        const setting = byTag.get(model.tag) ?? null;
        if (!admin && setting && !setting.offered) return [];
        const show = shows[index] ?? null;
        if (!admin && show?.capabilities.includes("embedding")) return [];
        const engineKind = engineFor(model.tag, setting);
        const running = loaded.filter((entry) => baseOf(entry.name, settings) === model.tag);
        const runner = runners.get(model.tag) ?? null;
        const estimate = hardware
            ? fit.estimateLoad(
                  {
                      weightsBytes: model.sizeBytes,
                      paramsB: show?.paramsB ?? null,
                      shape: show?.shape ?? null,
                      context: setting?.load.contextLength ?? core.PLANNED_CONTEXT_TOKENS,
                      kvCacheType: engineKind === "llamacpp" ? (setting?.load.kvCacheType ?? engineConfig.kvCacheType) : engineConfig.kvCacheType
                  },
                  hardware,
                  engineKind
              )
            : null;
        const ollamaLoaded = running.length
            ? {
                  sizeBytes: running.reduce((sum, entry) => sum + entry.sizeBytes, 0),
                  vramBytes: running.reduce((sum, entry) => sum + entry.vramBytes, 0),
                  expiresAt: running.reduce<number | null>((latest, entry) => (entry.expiresAt === null || latest === null ? null : Math.max(latest, entry.expiresAt)), running[0]!.expiresAt),
                  contextLength: running[0]!.contextLength
              }
            : null;
        // A ready llama-server holds the file; how much of it sits on a card it does not report.
        const runnerLoaded =
            runner?.state === "ready" ? { sizeBytes: model.sizeBytes, vramBytes: 0, expiresAt: null, contextLength: runnerContext(runner.args) } : null;
        return [
            {
                ...model,
                capabilities: show?.capabilities ?? [],
                trainedContext: show?.trainedContext ?? null,
                setting: admin ? setting : null,
                loaded: runnerLoaded ?? ollamaLoaded,
                loading: state.loading.has(key(engine.id, model.tag)) || runner?.state === "starting" || runner?.state === "loading",
                stats: summarize(state.stats.get(key(engine.id, model.tag)) ?? []),
                estimate,
                ignored: setting ? params.ignoredLoad(engineKind, setting.load) : [],
                engine: engineKind,
                llamaReady: show?.gguf ?? false,
                runner,
                drafts: admin ? draftChoices(model, show, others) : [],
                snapshot: false
            }
        ];
    });
    // The safetensors snapshots beside them, which vLLM or SGLang run.
    const served = downloaded.flatMap((model): ModelRow[] => {
        const setting = byTag.get(model.ref) ?? null;
        if (!admin && setting && !setting.offered) return [];
        const engineKind = engineFor(model.ref, setting);
        const runner = runners.get(model.ref) ?? null;
        const context = setting?.load.contextLength ?? core.PLANNED_CONTEXT_TOKENS;
        const estimate = hardware
            ? fit.estimateLoad(
                  { weightsBytes: model.sizeBytes, paramsB: paramsOfRef(model.ref), context, kvCacheType: setting?.load.kvCacheType ?? engineConfig.kvCacheType },
                  hardware,
                  engineKind
              )
            : null;
        return [
            {
                tag: model.ref,
                sizeBytes: model.sizeBytes,
                quant: model.format.toUpperCase(),
                family: null,
                parameterSize: paramsOfRef(model.ref) ? `${paramsOfRef(model.ref)}B` : null,
                modifiedAt: null,
                capabilities: [],
                trainedContext: null,
                setting: admin ? setting : null,
                // A ready runner holds the whole model on the cards, its cache beside it.
                loaded: runner?.state === "ready" ? { sizeBytes: model.sizeBytes, vramBytes: model.sizeBytes, expiresAt: null, contextLength: sa.servingContext(runner.args) } : null,
                loading: runner?.state === "starting" || runner?.state === "loading",
                stats: summarize(state.stats.get(key(engine.id, model.ref)) ?? []),
                estimate,
                ignored: setting ? params.ignoredLoad(engineKind, setting.load) : [],
                engine: engineKind,
                llamaReady: false,
                runner,
                drafts: [],
                snapshot: true
            }
        ];
    });
    return {
        ...base,
        llamaCardUnused: unused.unused,
        llamaCardReason: unused.reason,
        servingRefusal: servingMachine ? servingMachine.refusal : "no-nvidia",
        servingSharedMemory: servingMachine?.sharedMemory ?? false,
        running: true,
        models: [...models, ...served],
        modelsBytes: installed.reduce((sum, model) => sum + model.sizeBytes, 0) + downloaded.reduce((sum, model) => sum + model.sizeBytes, 0)
    };
}

// ---- the picker and the answers ---------------------------------------------------------

/** What the picker shows of one engine's models: their capabilities and context, which to hide. */
export async function pickerInfo(engineId: string, tags: readonly string[]): Promise<Record<string, rows.TagInfo>> {
    const settings = await settingsOf(engineId).catch(() => []);
    const byTag = new Map(settings.map((row) => [row.tag, row]));
    const needsLoaded = settings.some((row) => !row.loadOnDemand);
    const loaded = needsLoaded ? await loadedOn(engineId).catch(() => []) : [];
    // A llama.cpp model is loaded while its llama-server is ready, as the screen last read it.
    const needsRunners = settings.some((row) => !row.loadOnDemand && ownRunner(row.engine));
    const readyRunners = needsRunners
        ? new Set(
              await llama()
                  .then((module) => module.runnersOn(engineId))
                  .then((list) => list.filter((runner) => runner.status === "ready").map((runner) => runner.tag))
                  .catch(() => [] as string[])
          )
        : new Set<string>();
    const state = registry();
    const out: Record<string, rows.TagInfo> = {};
    for (const tag of tags) {
        const setting = byTag.get(tag);
        // Never waits on `/api/show`: the picker answers from what is known and reads the rest behind.
        // A snapshot is not Ollama's: there is nothing to ask it about one.
        const show = state.show.get(key(engineId, tag));
        if (!show && !isSnapshotRef(tag)) void showOf(engineId, tag);
        const engine = engineFor(tag, setting);
        const loadedNow = ownRunner(engine) ? readyRunners.has(tag) : loaded.some((entry) => baseOf(entry.name, settings) === tag);
        out[tag] = {
            ...(setting?.load.contextLength ? { contextTokens: setting.load.contextLength } : show?.trainedContext ? { contextTokens: Math.min(show.trainedContext, 131_072) } : {}),
            ...(show ? { vision: show.capabilities.includes("vision"), thinking: show.capabilities.includes("thinking"), embedding: show.capabilities.includes("embedding") } : {}),
            ...(setting && (!setting.offered || (!setting.loadOnDemand && !loadedNow)) ? { hidden: true } : {}),
            ...(ownRunner(engine) ? { engine: engine as Exclude<params.Engine, "ollama"> } : {})
        };
    }
    return out;
}

/** Every model on a running model server, for the picker, with what is known of each. */
export async function pickerEntries(): Promise<{ engine: EngineRow; tags: string[]; info: Record<string, rows.TagInfo> }[]> {
    const { serverModelEntries } = await import("@/lib/polar/server-models/service");
    const entries = await serverModelEntries();
    return Promise.all(entries.map(async (entry) => ({ ...entry, info: await pickerInfo(entry.engine.id, entry.tags).catch(() => ({})) })));
}

/**
 * The `fetch` one answer from a server model goes through: it names the
 * model's profile, lays the person's preset and the model's system prompt
 * over the request (`params.overlayRequest`), and times the answer as it
 * streams back. Every other request passes as it is.
 */
export function answerFetch(
    engineId: string,
    tag: string,
    presetFor: () => Promise<{ inference: params.InferenceParams; systemPrompt: string } | null>
): typeof fetch {
    const send = engineFetch(engineId);
    const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const path = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://engine").pathname;
        if (!path.endsWith("/chat/completions") || typeof init?.body !== "string") return send(input, init);
        let body: Record<string, unknown>;
        try {
            body = JSON.parse(init.body) as Record<string, unknown>;
        } catch {
            return send(input, init);
        }
        const [settings, preset] = await Promise.all([settingsOf(engineId).catch(() => []), presetFor().catch(() => null)]);
        const setting = settings.find((row) => row.tag === tag);
        const system = [setting?.systemPrompt.trim() ?? "", preset?.systemPrompt.trim() ?? ""].filter(Boolean).join("\n\n");
        const startedAt = Date.now();
        let next: Record<string, unknown>;
        let response: Response;
        const engine = engineFor(tag, setting);
        if (ownRunner(engine)) {
            // No profile holds a llama.cpp, vLLM or SGLang model's defaults: they
            // ride the request under the person's preset, which rides under the request.
            const inference = { ...(setting?.inference ?? {}), ...(preset?.inference ?? {}) };
            next = params.overlayRequest(body, { inference, systemPrompt: system }, tag, engine);
            const runner = await llamaRunnerFor(engineId, setting, init?.signal ?? null, tag);
            if (!runner) return runnerUnavailable();
            response = await (await llama()).runnerFetch(engineId, runner.port)(input, { ...init, body: JSON.stringify(next) });
        } else {
            const overlay = preset || system ? { inference: preset?.inference ?? {}, systemPrompt: system } : null;
            next = params.overlayRequest(body, overlay, setting?.profileTag ?? tag);
            response = await send(input, { ...init, body: JSON.stringify(next) });
        }
        markUsed(engineId, tag, startedAt);
        const finish = (sample: AnswerSample) => {
            recordSample(engineId, tag, sample);
            markUsed(engineId, tag);
            void sweepKeepAlive(engineId);
        };
        if (!response.ok || !response.body) return response;
        if (next.stream !== true) {
            // A whole answer: its usage says what was written, the time is the whole call's.
            const raw = await response.text();
            let tokens: number | null = null;
            try {
                const usage = (JSON.parse(raw) as { usage?: { completion_tokens?: unknown } }).usage?.completion_tokens;
                tokens = typeof usage === "number" ? usage : null;
            } catch {
                tokens = null;
            }
            const endedAt = Date.now();
            finish({ at: endedAt, ttftMs: null, outputTokens: tokens, tokensPerSecond: tokens && endedAt > startedAt ? Math.round((tokens / ((endedAt - startedAt) / 1000)) * 10) / 10 : null });
            return new Response(raw, { status: response.status, headers: response.headers });
        }
        return new Response(meterStream(response.body, startedAt, finish), { status: response.status, headers: response.headers });
    };
    return wrapped as typeof fetch;
}

/**
 * The runner that answers for a llama.cpp model: the one loaded, else one
 * started for this answer when the model is loaded on demand, waited for
 * while it reads the model.
 */
async function llamaRunnerFor(engineId: string, setting: SettingRow | undefined, signal: AbortSignal | null, tag: string): Promise<llamaTypes.RunnerRow | null> {
    const engine = (await listEngines()).find((entry) => entry.id === engineId && entry.status === "running");
    if (!engine) return null;
    const module = await llama();
    if (isSnapshotRef(tag)) {
        // A snapshot with no settings yet is loaded on demand, as an Ollama model is.
        const start = setting?.loadOnDemand === false ? null : () => loadSnapshot(engine, engine.serverId, tag, null, true);
        return module.readyRunner(engine, tag, start, signal);
    }
    if (!setting) return null;
    const start = setting.loadOnDemand
        ? async () => {
              const [hardware, server, tags] = await Promise.all([
                  serverHardwareOf(engine.serverId),
                  engineSettings(engine),
                  engineJson(engineId, "/api/tags").then((body) => readInstalled(body).models)
              ]);
              return module.startRunner({ actorId: null, engine, tag: setting.tag, load: setting.load, server, hardware, installed: tags, onDemand: true });
          }
        : null;
    return module.readyRunner(engine, setting.tag, start, signal);
}

/** The answer when a llama.cpp model is not there to answer, as an OpenAI-compatible error. */
function runnerUnavailable(): Response {
    return Response.json(
        // An API error body, read by the program that called; the chat words it from the status.
        { error: { message: "The model is not loaded on its server and could not be loaded now.", type: "unavailable_error", code: 503 } }, // i18n-ignore
        { status: 503 }
    );
}

/** The engines and their servers, for the screen's picker. */
export async function enginesForScreen(): Promise<EngineRow[]> {
    return listEngines();
}
