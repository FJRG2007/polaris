/**
 * The models on this deployment's own servers: one Ollama per server an
 * administrator turns it on for (the `polar-models-engine` catalog app), the
 * models pulled into it, and the picker's list of them.
 *
 * Pulls run here, in the dashboard, streaming Ollama's progress into memory:
 * a pull outlives the request that started it, and the screen reads where it
 * stands. A restart of the dashboard forgets a pull under way; Ollama keeps
 * the layers that arrived, so Install again resumes it.
 */

import * as rows from "./rows";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { machineGpus } from "@/lib/gpu/gpu-live";
import { machineDrm } from "@/lib/gpu/drm-live";
import { engineHardware } from "@/lib/polar/local-models/fit";
import { hostSubject } from "@/lib/metrics-shared";
import { engineBindAddress, engineFetch } from "./transport";
import { getOrCreateHostTarget } from "@/lib/deploy-target-service";
import { installApp, uninstallApp } from "@/lib/apps/install-service";

/** Why a step on a server's models was refused. The action words each one. */
export type ServerModelsRefusal =
    "gone" | "public" | "unknown" | "swarm" | "exists" | "absent" | "disk" | "unreachable";

export interface EngineRow {
    readonly id: string;
    readonly ownerId: string;
    readonly status: string;
    /** `local` or the host's id, as the servers screens address it. */
    readonly serverId: string;
    readonly serverName: string;
}

const ENGINE_SELECT = {
    id: true,
    ownerId: true,
    status: true,
    targetId: true
} as const;

/** Every model server that is not removed, with the server it runs on. */
export async function listEngines(): Promise<EngineRow[]> {
    const installs = await prisma.installedApp.findMany({
        where: { catalogId: rows.ENGINE_APP, status: { not: "removed" } },
        select: ENGINE_SELECT,
        take: 64
    });
    const targetIds = installs.flatMap((install) => (install.targetId ? [install.targetId] : []));
    const targets = targetIds.length
        ? await prisma.deployTarget.findMany({
              where: { id: { in: targetIds } },
              select: {
                  id: true,
                  kind: true,
                  hostId: true,
                  name: true,
                  host: { select: { name: true } }
              }
          })
        : [];
    const byId = new Map(targets.map((target) => [target.id, target]));
    return installs.flatMap((install) => {
        const target = install.targetId ? byId.get(install.targetId) : undefined;
        if (!target) return [];
        const local = target.kind === "local" || !target.hostId;
        return [
            {
                id: install.id,
                ownerId: install.ownerId,
                status: install.status,
                serverId: local ? core.LOCAL_SERVER_ID : target.hostId!,
                serverName: target.host?.name ?? target.name
            }
        ];
    });
}

/** The model server on one server, or null. */
export async function engineOn(serverId: string): Promise<EngineRow | null> {
    return (await listEngines()).find((engine) => engine.serverId === serverId) ?? null;
}

// ---- in-memory state, kept across hot reloads -----------------------------

interface PullEntry {
    state: rows.PullState;
    paused: boolean;
    controller: AbortController;
}

interface TagsEntry {
    at: number;
    tags: string[];
    refreshing: Promise<string[]> | null;
}

interface Registry {
    pulls: Map<string, Map<string, PullEntry>>;
    tags: Map<string, TagsEntry>;
    /** Servers whose model server is being created, before its row exists. */
    starting: Set<string>;
}

const REGISTRY = Symbol.for("polaris.polar.server-models");

function registry(): Registry {
    const holder = globalThis as { [REGISTRY]?: Registry };
    holder[REGISTRY] ??= { pulls: new Map(), tags: new Map(), starting: new Set() };
    return holder[REGISTRY];
}

/** How long a tag list is fresh; older ones are answered and read again behind. */
const TAGS_FRESH_MS = 30_000;
const TAGS_TIMEOUT_MS = 8_000;

async function readTagsNow(engineId: string): Promise<string[]> {
    const response = await engineFetch(engineId)("http://engine/api/tags", {
        signal: AbortSignal.timeout(TAGS_TIMEOUT_MS)
    });
    if (!response.ok) throw new Error(`model server answered ${response.status}`);
    return rows.readTags(await response.json());
}

/**
 * The tags one model server lists. A fresh list is answered at once; a stale
 * one is answered and read again in the background; with none at all the call
 * waits up to `waitMs` and answers nothing past it, so the picker never stalls
 * on a server that is off.
 */
export async function engineTags(engineId: string, waitMs = TAGS_TIMEOUT_MS): Promise<string[]> {
    const cache = registry().tags;
    const held = cache.get(engineId);
    const refresh = (): Promise<string[]> => {
        const entry = cache.get(engineId) ?? { at: 0, tags: [], refreshing: null };
        if (entry.refreshing) return entry.refreshing;
        entry.refreshing = readTagsNow(engineId)
            .then((tags) => {
                cache.set(engineId, { at: Date.now(), tags, refreshing: null });
                return tags;
            })
            .catch((error: unknown) => {
                entry.refreshing = null;
                throw error;
            });
        cache.set(engineId, entry);
        return entry.refreshing;
    };
    if (held && held.at > 0) {
        if (Date.now() - held.at > TAGS_FRESH_MS) void refresh().catch(() => undefined);
        return held.tags;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<string[]>((resolve) => {
        timer = setTimeout(() => resolve([]), waitMs);
    });
    try {
        return await Promise.race([refresh(), late]);
    } catch {
        return [];
    } finally {
        clearTimeout(timer);
    }
}

function forgetTags(engineId: string): void {
    registry().tags.delete(engineId);
}

// ---- the screen --------------------------------------------------------------

/** A server's hardware as the fit estimate reads it, or null before it is measured. */
export async function serverHardwareOf(serverId: string): Promise<core.LocalHardware | null> {
    const subject = hostSubject(serverId);
    const sample = await prisma.metricSample.findFirst({
        where: { subjectType: "host", subjectId: subject },
        orderBy: { ts: "desc" },
        select: { memTotalBytes: true, diskTotalBytes: true, diskUsedBytes: true }
    });
    return rows.serverHardware(sample, machineGpus(subject)?.gpus ?? [], machineDrm(subject));
}

export interface ServerModelsView {
    readonly hardware: core.LocalHardware | null;
    readonly runtime: { readonly version: string; readonly running: boolean } | null;
    readonly jobs: readonly core.LocalJob[];
    readonly installed: readonly string[];
}

function engineJob(engine: EngineRow | null, starting: boolean): core.LocalJob | null {
    if (starting || engine?.status === "installing") return { kind: "runtime", step: "install" };
    if (engine?.status === "failed") return { kind: "runtime", step: "failed", code: "install" };
    return null;
}

/** One server's models as the install rows read them. */
export async function serverModelsView(serverId: string): Promise<ServerModelsView> {
    const [engine, hardware] = await Promise.all([engineOn(serverId), serverHardwareOf(serverId)]);
    const state = registry();
    const runtimeJob = engineJob(engine, state.starting.has(serverId));
    let installed: string[] = [];
    let running = false;
    if (engine && engine.status === "running") {
        try {
            // The administrator's own screen reads the list as it is now.
            installed = await readTagsNow(engine.id);
            state.tags.set(engine.id, { at: Date.now(), tags: installed, refreshing: null });
            running = true;
        } catch {
            running = false;
        }
    }
    const pulls = engine ? [...(state.pulls.get(engine.id)?.entries() ?? [])] : [];
    return {
        // The catalog's models run on Ollama, whose container is handed NVIDIA's cards only.
        hardware: hardware && engineHardware(hardware, "ollama"),
        runtime:
            engine && engine.status !== "installing" && engine.status !== "failed"
                ? { version: core.OLLAMA_VERSION, running }
                : null,
        jobs: [
            ...(runtimeJob ? [runtimeJob] : []),
            ...pulls.map(([tag, entry]) => rows.pullJob(tag, entry.state, entry.paused))
        ],
        installed
    };
}

// ---- steps ------------------------------------------------------------------

/** Create the model server on a server, in the background: pulling Ollama's
 *  image takes minutes, and the screen reads `installing` meanwhile. */
async function turnOn(actorId: string, serverId: string): Promise<ServerModelsRefusal | null> {
    const existing = await engineOn(serverId);
    // One that failed to start is taken down, its models kept, and made again.
    if (existing?.status === "failed")
        await uninstallApp(existing.ownerId, existing.id, { deleteData: false });
    else if (existing) return "exists";
    const state = registry();
    if (state.starting.has(serverId)) return null;
    if (serverId !== core.LOCAL_SERVER_ID) {
        const host = await prisma.host.findFirst({
            where: { id: serverId, ownerId: actorId },
            select: { id: true, name: true }
        });
        if (!host) return "gone";
        // A stack publishes through the swarm's mesh on every interface and
        // ignores the address a port is bound to, so the server's target is
        // made a compose one, and an existing swarm target is refused.
        const target = await getOrCreateHostTarget(host.id, actorId, host.name, "compose");
        if (target.runtime === "swarm") return "swarm";
    } else {
        const target = await prisma.deployTarget.findFirst({
            where: { ownerId: actorId, kind: "local" },
            select: { runtime: true }
        });
        if (target?.runtime === "swarm") return "swarm";
    }
    const bind = await engineBindAddress(serverId);
    if ("refusal" in bind) return bind.refusal;
    state.starting.add(serverId);
    void installApp(
        actorId,
        actorId,
        { catalogId: rows.ENGINE_APP, name: "Polar model server", serverId, storage: [], env: [] }, // i18n-ignore
        { hostIp: bind.address }
    )
        .catch((error: unknown) => console.error("polar: the model server did not install:", error))
        .finally(() => state.starting.delete(serverId));
    return null;
}

async function turnOff(engine: EngineRow, models: boolean): Promise<void> {
    const state = registry();
    for (const entry of state.pulls.get(engine.id)?.values() ?? []) entry.controller.abort();
    state.pulls.delete(engine.id);
    forgetTags(engine.id);
    // Its llama.cpp runners mount its models volume: they go first, or the
    // volume could not be removed and they would outlive the server.
    await (
        await import("@/lib/polar/local-models/llama")
    )
        .stopAllRunners(engine)
        .catch(() => undefined);
    await uninstallApp(engine.ownerId, engine.id, { deleteData: models });
    // Its downloads and its models' settings name this install, which a
    // server turned on again does not reuse: they go with it.
    await (await import("@/lib/polar/local-models/downloads")).forgetDownloads(engine.id);
    await prisma.polarServerModelSetting
        .deleteMany({ where: { engineId: engine.id } })
        .catch(() => undefined);
}

/** Read one pull's stream into its entry until it ends. */
async function runPull(engineId: string, tag: string, entry: PullEntry): Promise<void> {
    const state = registry();
    try {
        const response = await engineFetch(engineId)("http://engine/api/pull", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ model: tag, stream: true }),
            signal: entry.controller.signal
        });
        if (!response.ok || !response.body) {
            entry.state = rows.readPullLine(entry.state, await response.text().catch(() => ""));
            if (!entry.state.code)
                entry.state = {
                    ...entry.state,
                    code: response.status === 404 ? "not-found" : "registry"
                };
            return;
        }
        const decoder = new TextDecoder();
        let buffered = "";
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
            buffered += decoder.decode(chunk, { stream: true });
            let newline = buffered.indexOf("\n");
            while (newline >= 0) {
                entry.state = rows.readPullLine(entry.state, buffered.slice(0, newline));
                buffered = buffered.slice(newline + 1);
                newline = buffered.indexOf("\n");
            }
        }
        if (buffered.trim()) entry.state = rows.readPullLine(entry.state, buffered);
        // A stream that ends without saying so stopped on the way.
        if (!entry.state.done && !entry.state.code)
            entry.state = { ...entry.state, code: "offline" };
    } catch {
        if (!entry.controller.signal.aborted) entry.state = { ...entry.state, code: "offline" };
    } finally {
        const pulls = state.pulls.get(engineId);
        // A finished pull is the list's now; a canceled one is gone.
        if (entry.state.done || (entry.controller.signal.aborted && !entry.paused)) {
            if (pulls?.get(tag) === entry) pulls.delete(tag);
        }
        if (entry.state.done) forgetTags(engineId);
    }
}

function startPull(engineId: string, tag: string): void {
    const state = registry();
    const pulls = state.pulls.get(engineId) ?? new Map<string, PullEntry>();
    state.pulls.set(engineId, pulls);
    const current = pulls.get(tag);
    if (current && !current.paused && !current.state.code && !current.controller.signal.aborted)
        return;
    const entry: PullEntry = {
        state: rows.PULL_START,
        paused: false,
        controller: new AbortController()
    };
    pulls.set(tag, entry);
    void runPull(engineId, tag, entry);
}

function stopPull(engineId: string, tag: string, keep: boolean): void {
    const pulls = registry().pulls.get(engineId);
    const entry = pulls?.get(tag);
    if (!entry) return;
    entry.paused = keep;
    entry.controller.abort();
    if (!keep) pulls!.delete(tag);
}

async function removeModel(engine: EngineRow, tag: string): Promise<boolean> {
    const engineId = engine.id;
    // Nothing reads a file while it is deleted: a llama-server on it is taken down first.
    await (
        await import("@/lib/polar/local-models/llama")
    )
        .stopRunnersReading(engine, tag)
        .catch(() => undefined);
    const response = await engineFetch(engineId)("http://engine/api/delete", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: tag }),
        signal: AbortSignal.timeout(TAGS_TIMEOUT_MS)
    }).catch(() => null);
    forgetTags(engineId);
    const removed = response !== null && (response.ok || response.status === 404);
    // Its settings and the profile made from them would otherwise keep its weights on disk.
    if (removed)
        await (
            await import("@/lib/polar/local-models/runtime")
        )
            .forgetModelSettings(engineId, tag)
            .catch(() => undefined);
    return removed;
}

/**
 * Restart a model server that exists but has stopped answering, the way
 * Deploy restarts any service: its models and settings are kept. "absent"
 * when the server has none.
 */
export async function restartEngine(serverId: string): Promise<ServerModelsRefusal | null> {
    const engine = await engineOn(serverId);
    if (!engine) return "absent";
    const install = await prisma.installedApp.findUnique({
        where: { id: engine.id },
        select: { applicationId: true }
    });
    if (!install?.applicationId) return "absent";
    forgetTags(engine.id);
    const { restartApplication } = await import("@/lib/deploy-service");
    await restartApplication(install.applicationId, engine.ownerId);
    return null;
}

/** One step on a server's models, for an administrator. The runtime steps
 *  create and remove the model server itself. */
export async function serverModelAction(
    actorId: string,
    serverId: string,
    action: core.LocalInstallAction
): Promise<ServerModelsRefusal | null> {
    if (action.kind === "runtime") return turnOn(actorId, serverId);
    const engine = await engineOn(serverId);
    if (!engine) return "absent";
    switch (action.kind) {
        case "uninstall":
            await turnOff(engine, action.models);
            return null;
        case "pull": {
            if (engine.status !== "running") return "unreachable";
            const hardware = await serverHardwareOf(serverId);
            if (hardware?.freeDiskBytes !== undefined && hardware.freeDiskBytes < action.sizeBytes)
                return "disk";
            startPull(engine.id, action.tag);
            return null;
        }
        case "pull-hf":
            // A Hub file reaches a server through `local-models/downloads.ts`, which checks it against the Hub.
            return "unknown";
        case "load":
        case "unload":
        case "stop-engine":
            // A server's models are loaded from its own screen (`local-models/runtime.ts`).
            return "unknown";
        case "stop":
            stopPull(engine.id, action.tag, action.keep);
            return null;
        case "remove":
            return (await removeModel(engine, action.tag)) ? null : "unreachable";
    }
}

// ---- the picker -------------------------------------------------------------

/** How long the picker waits for a server it has never listed before. */
const PICKER_WAIT_MS = 2_000;

/** Every model on a running model server, for the picker. */
export async function serverModelEntries(): Promise<{ engine: EngineRow; tags: string[] }[]> {
    const engines = (await listEngines()).filter((engine) => engine.status === "running");
    return Promise.all(
        engines.map(async (engine) => ({
            engine,
            tags: await engineTags(engine.id, PICKER_WAIT_MS)
        }))
    );
}
