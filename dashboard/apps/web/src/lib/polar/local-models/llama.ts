/**
 * llama.cpp on the deployment's model servers: one `llama-server` per model
 * an administrator set to run on it, beside that server's Ollama.
 *
 * - The file is the one Ollama downloaded from Hugging Face and checked
 *   against the SHA-256 the Hub publishes (`download.ts`): its blob in the
 *   models volume, which the runner mounts by its exact name and never owns.
 *   Only Hub models are offered - their blob is the upstream GGUF byte for
 *   byte - while a model from Ollama's own library is Ollama's packaging, which
 *   llama.cpp is not promised to read.
 * - Every setting is a flag (`llama-args.ts`), so nothing has to be written
 *   into the container, and it starts the same on this machine (the host
 *   daemon) and on another server (over SSH): through the deploy ports every
 *   other container Polaris runs goes through.
 * - Its port is published on the model server's own private address, and
 *   reached the same way (`endpointFetch`): it answers anybody who reaches it.
 * - What it is doing is read from its `/health`, its container's state and,
 *   when it stopped, the end of its output - turned into a word the screen
 *   says (`RunnerFailure`), never shown as it is.
 *
 * Server-only.
 */

import { isIP } from "node:net";
import { prisma, type Prisma } from "@polaris/db";
import * as core from "@polaris/core";
import type { RuntimePorts } from "@polaris/deploy";
import { engineEndpoint, engineFetch, endpointFetch } from "@/lib/polar/server-models/transport";
import type { EngineRow } from "@/lib/polar/server-models/service";
import * as rows from "@/lib/polar/server-models/rows";
import * as la from "./llama-args";
import * as engines from "./engine-service";
import * as releases from "./engine-releases";
import type * as params from "./params";
import { isHfRef } from "./hf";

export type LlamaRefusal = "not-gguf" | "unverified" | "draft" | "ports" | "unreachable" | "absent";

const READ_TIMEOUT_MS = 8_000;
const HEALTH_TIMEOUT_MS = 4_000;
const CHECK_FRESH_MS = 5_000;
const METRICS_FRESH_MS = 10_000;
/** A runner with no container this long after it was asked for did not start. */
const START_GRACE_MS = 3 * 60_000;
/** How long an answer waits for a runner it started to load. */
const ON_DEMAND_WAIT_MS = 3 * 60_000;

export interface RunnerRow {
    readonly id: string;
    readonly engineId: string;
    readonly tag: string;
    readonly draftTag: string | null;
    readonly port: number;
    readonly image: string;
    readonly args: readonly string[];
    readonly status: string;
    readonly code: string | null;
    readonly onDemand: boolean;
    readonly createdAt: Date;
}

const RUNNER_SELECT = {
    id: true,
    engineId: true,
    tag: true,
    draftTag: true,
    port: true,
    image: true,
    args: true,
    status: true,
    code: true,
    onDemand: true,
    createdAt: true
} as const;

function rowOf(raw: {
    id: string;
    engineId: string;
    tag: string;
    draftTag: string | null;
    port: number;
    image: string;
    args: unknown;
    status: string;
    code: string | null;
    onDemand: boolean;
    createdAt: Date;
}): RunnerRow {
    return { ...raw, args: Array.isArray(raw.args) ? raw.args.filter((part): part is string => typeof part === "string").slice(0, 80) : [] };
}

// ---- in-memory state ----------------------------------------------------------------

interface Registry {
    checked: Map<string, { at: number; status: RunnerStatus }>;
    metrics: Map<string, { at: number; metrics: la.LlamaMetrics }>;
    starting: Map<string, Promise<void>>;
}

const REGISTRY = Symbol.for("polaris.polar.local-models.llama");

function registry(): Registry {
    const holder = globalThis as { [REGISTRY]?: Registry };
    holder[REGISTRY] ??= { checked: new Map(), metrics: new Map(), starting: new Map() };
    return holder[REGISTRY];
}

/** Forget everything held in memory. For tests. */
export function resetLlamaState(): void {
    const holder = globalThis as { [REGISTRY]?: Registry };
    delete holder[REGISTRY];
}

const keyOf = (engineId: string, tag: string) => `${engineId}\n${tag}`;

// ---- where it runs ----------------------------------------------------------------------

async function engineTarget(engineId: string): Promise<{ applicationId: string; target: { id: string; kind: string; hostId: string | null; runtime: string; proxyNetwork: string } } | null> {
    const install = await prisma.installedApp.findUnique({ where: { id: engineId }, select: { applicationId: true, targetId: true } });
    if (!install?.applicationId || !install.targetId) return null;
    const target = await prisma.deployTarget.findUnique({
        where: { id: install.targetId },
        select: { id: true, kind: true, hostId: true, runtime: true, proxyNetwork: true }
    });
    return target ? { applicationId: install.applicationId, target } : null;
}

/** The model server's models volume, by its exact name on its machine. */
async function modelsVolume(applicationId: string): Promise<string | null> {
    const volume = await prisma.volume.findFirst({
        where: { applicationId, kind: "volume" },
        select: { name: true, source: true },
        orderBy: { createdAt: "asc" }
    });
    if (!volume) return null;
    const { appVolumeName } = await import("@/lib/deploy/host-resources");
    return appVolumeName(applicationId, volume.source ?? volume.name);
}

/** The address a runner is published on: the model server's own. */
async function runnerHostIp(engineId: string): Promise<string | null> {
    const endpoint = await engineEndpoint(engineId);
    if (endpoint.kind === "remote") return "127.0.0.1";
    return isIP(endpoint.host) !== 0 ? endpoint.host : null;
}

/** A `fetch` to one runner, whatever host the caller wrote. */
export function runnerFetch(engineId: string, port: number): typeof fetch {
    return endpointFetch(async () => ({ ...(await engineEndpoint(engineId)), port }));
}

async function withPorts<T>(engine: Pick<EngineRow, "id" | "ownerId">, work: (ports: RuntimePorts) => Promise<T>): Promise<T> {
    const placed = await engineTarget(engine.id);
    if (!placed) throw new Error("the model server has no machine");
    const { getPorts } = await import("@/lib/deploy/runtime");
    const ports = await getPorts(placed.target, engine.ownerId);
    try {
        return await work(ports);
    } finally {
        await ports.dispose().catch(() => undefined);
    }
}

// ---- which card ----------------------------------------------------------------------------

/** The machine a model server runs on, as its deploy target says. */
export interface PlacementTarget {
    readonly kind: string;
    readonly hostId: string | null;
    readonly runtime: string;
}

/** Codes a ROCm runner stops with that Vulkan may not: the card, its runtime, the program itself. */
const ROCM_FAILURES: readonly string[] = ["gpu", "exited", "load", "start"];

/**
 * Whether a model's next start stays off ROCm: its runner ran on ROCm and
 * stopped in a way that points at ROCm, or already moved to Vulkan - so a
 * restart does not try ROCm again and fail once more. A model started afresh
 * (no runner row) tries ROCm again. Pure.
 */
export function stayOffRocm(runner: Pick<RunnerRow, "image" | "status" | "code"> | null): boolean {
    if (!runner) return false;
    const variant = la.variantOfImage(runner.image);
    if (variant === "vulkan") return true;
    return runner.status === "failed" && variant === "rocm" && ROCM_FAILURES.includes(runner.code ?? "exited");
}

/**
 * Which build of llama.cpp a model server's machine runs, and what its
 * container is handed: NVIDIA's cards as a GPU app gets them, else its AMD
 * and Intel cards as `/dev/dri` (and `/dev/kfd` for ROCm) - which a swarm
 * stack cannot take, nor a host daemon that predates `gpuDevices`. A ROCm
 * runner that just failed is started on Vulkan next, so a kernel ROCm does not
 * suit falls back by itself instead of failing the same way every time.
 */
export async function llamaPlacement(
    target: PlacementTarget,
    hardware: core.LocalHardware | null,
    avoidRocm = false
): Promise<la.LlamaPlacement & { readonly reason: la.CardUnusedReason | null }> {
    const { gpuRefusal, machineSubjectOf } = await import("@/lib/deploy/gpu-service");
    const { machineGpus } = await import("@/lib/gpu/gpu-live");
    const { machineDrm } = await import("@/lib/gpu/drm-live");
    const { usableCards } = await import("@/lib/gpu/drm");
    const { getCapabilities } = await import("@polaris/config");
    const subject = machineSubjectOf(target);
    const cardsUsable = gpuRefusal(target, machineGpus(subject) !== null) === null;
    const drm = machineDrm(subject);
    const local = target.kind === "local" || !target.hostId;
    const swarm = target.runtime === "swarm";
    const daemonTooOld = local && getCapabilities().gpuDevices !== true;
    const usable = usableCards(drm);
    const dri: la.DriAccess | null = drm
        ? {
              cards: usable.map((card) => ({ vendor: card.vendor, renderGid: card.renderGid })),
              kfd: drm.kfd,
              gfxTargets: drm.gfxTargets,
              arch: drm.arch,
              devicesAllowed: !swarm && !daemonTooOld
          }
        : null;
    const placement = la.variantFor(hardware?.gpus ?? [], cardsUsable, dri, avoidRocm);
    const reason =
        placement.note === "card-unused"
            ? la.cardUnusedReason({ swarm, daemonTooOld, usableCards: usable.length, cards: drm?.cards.length ?? 0 })
            : null;
    return { ...placement, reason };
}

// ---- rows --------------------------------------------------------------------------------

/** Every runner of one model server. */
export async function runnersOn(engineId: string): Promise<RunnerRow[]> {
    const found = await prisma.polarLlamaRunner.findMany({ where: { engineId }, select: RUNNER_SELECT, take: 64 });
    return found.map(rowOf);
}

async function runnerOf(engineId: string, tag: string): Promise<RunnerRow | null> {
    const found = await prisma.polarLlamaRunner.findUnique({ where: { engineId_tag: { engineId, tag } }, select: RUNNER_SELECT });
    return found ? rowOf(found) : null;
}

async function setStatus(id: string, status: string, code: string | null): Promise<void> {
    await prisma.polarLlamaRunner.updateMany({ where: { id }, data: { status, code } }).catch(() => undefined);
}

// ---- what a model is ------------------------------------------------------------------------

interface ModelFacts {
    readonly files: { model: string; projector: string | null; digest: string } | null;
    readonly architecture: string | null;
    readonly vocab: number | null;
    readonly trainedContext: number | null;
    readonly embedding: boolean;
}

async function factsOf(engineId: string, tag: string): Promise<ModelFacts | null> {
    try {
        const response = await engineFetch(engineId)("http://engine/api/show", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ model: tag }),
            signal: AbortSignal.timeout(READ_TIMEOUT_MS)
        });
        if (!response.ok) return null;
        const body = (await response.json()) as { modelfile?: unknown; model_info?: unknown; capabilities?: unknown };
        const { architecture, vocab } = la.vocabOf(body.model_info);
        const info = (body.model_info ?? {}) as Record<string, unknown>;
        const trained = architecture ? info[`${architecture}.context_length`] : undefined;
        return {
            files: isHfRef(tag) ? la.ggufFilesOf(body.modelfile) : null,
            architecture,
            vocab,
            trainedContext: typeof trained === "number" && trained > 0 ? trained : null,
            embedding: Array.isArray(body.capabilities) && body.capabilities.includes("embedding")
        };
    } catch {
        return null;
    }
}

/** Whether a Hub download of `tag` recorded a hash other than the file's. */
async function hashDiffers(engineId: string, tag: string, digest: string): Promise<boolean> {
    const download = await prisma.polarModelDownload
        .findUnique({ where: { engineId_ref: { engineId, ref: tag } }, select: { sha256: true } })
        .catch(() => null);
    return Boolean(download?.sha256 && download.sha256 !== digest);
}

export interface InstalledFacts {
    readonly tag: string;
    readonly sizeBytes: number;
}

/** Whether llama.cpp may run `tag` at all, and why not. */
export async function runnable(engineId: string, tag: string): Promise<"not-gguf" | "unverified" | null> {
    if (!isHfRef(tag)) return "not-gguf";
    const facts = await factsOf(engineId, tag);
    if (!facts?.files) return "not-gguf";
    return (await hashDiffers(engineId, tag, facts.files.digest)) ? "unverified" : null;
}

export interface DraftOption {
    readonly tag: string;
    readonly verdict: la.DraftVerdict;
}

/** Every other model on the server as a draft for `tag`, with what the rule says of each. */
export async function draftOptions(engineId: string, tag: string, installed: readonly InstalledFacts[]): Promise<DraftOption[]> {
    const main = installed.find((entry) => entry.tag === tag);
    if (!main || !isHfRef(tag)) return [];
    const mainFacts = await factsOf(engineId, tag);
    const candidates = installed.filter((entry) => entry.tag !== tag && isHfRef(entry.tag) && entry.sizeBytes < main.sizeBytes).slice(0, 40);
    const facts = await Promise.all(candidates.map((entry) => factsOf(engineId, entry.tag)));
    const mainDraft: la.DraftFacts = {
        tag,
        architecture: mainFacts?.architecture ?? null,
        sizeBytes: main.sizeBytes,
        vocab: mainFacts?.vocab ?? null,
        runnable: Boolean(mainFacts?.files)
    };
    return candidates.map((entry, index) => ({
        tag: entry.tag,
        verdict: la.draftVerdict(mainDraft, {
            tag: entry.tag,
            architecture: facts[index]?.architecture ?? null,
            sizeBytes: entry.sizeBytes,
            vocab: facts[index]?.vocab ?? null,
            runnable: Boolean(facts[index]?.files)
        })
    }));
}

// ---- starting and stopping ------------------------------------------------------------------

export interface StartInput {
    readonly actorId: string | null;
    readonly engine: Pick<EngineRow, "id" | "ownerId" | "serverId">;
    readonly tag: string;
    readonly load: params.LoadParams;
    readonly server: params.EngineSettings;
    readonly hardware: core.LocalHardware | null;
    readonly installed: readonly InstalledFacts[];
    readonly onDemand: boolean;
    /** Set when going back after a newer build failed; otherwise the server's channel decides. */
    readonly build?: string;
}

async function takenPorts(targetId: string): Promise<Set<number>> {
    const taken = new Set<number>();
    const { takenHostPorts } = await import("@/lib/apps/port-registry");
    for (const key of await takenHostPorts(targetId).catch(() => new Set<string>())) {
        const port = Number(String(key).split(":")[1]);
        if (Number.isInteger(port)) taken.add(port);
    }
    // Every runner, on every server: a few rows, and a port is never reused across them.
    const runners = await prisma.polarLlamaRunner.findMany({ select: { port: true }, take: 2000 });
    for (const runner of runners) taken.add(runner.port);
    return taken;
}

/**
 * Start one model's runner, in the background: the image is pulled and the
 * model read from disk while the screen says so. Refused when the model is
 * not a checked Hub file, when its draft model may not draft for it, or
 * when the server has no port left.
 */
export async function startRunner(input: StartInput): Promise<LlamaRefusal | null> {
    const { engine, tag, load } = input;
    if (!isHfRef(tag)) return "not-gguf";
    const facts = await factsOf(engine.id, tag);
    if (facts === null) return "unreachable";
    if (!facts.files) return "not-gguf";
    if (await hashDiffers(engine.id, tag, facts.files.digest)) return "unverified";
    let draft: { model: string; tag: string } | null = null;
    if (load.draftModel) {
        const options = await draftOptions(engine.id, tag, input.installed);
        const chosen = options.find((option) => option.tag === load.draftModel);
        const draftFacts = chosen?.verdict.ok ? await factsOf(engine.id, chosen.tag) : null;
        if (!chosen || !chosen.verdict.ok || !draftFacts?.files) return "draft";
        draft = { model: draftFacts.files.model, tag: chosen.tag };
    }
    const placed = await engineTarget(engine.id);
    if (!placed) return "absent";
    const [volume, hostIp] = await Promise.all([modelsVolume(placed.applicationId), runnerHostIp(engine.id).catch(() => null)]);
    if (!volume || !hostIp) return "unreachable";
    const existing = await runnerOf(engine.id, tag);
    const placement = await llamaPlacement(placed.target, input.hardware, stayOffRocm(existing));
    const { variant } = placement;
    const trained = facts.trainedContext;
    const context = load.contextLength ?? Math.min(trained ?? core.PLANNED_CONTEXT_TOKENS, core.PLANNED_CONTEXT_TOKENS);
    const argv = la.llamaArgs({
        model: facts.files.model,
        projector: facts.files.projector,
        alias: tag,
        load,
        server: input.server,
        context,
        draft: draft ? { model: draft.model } : null,
        embedding: facts.embedding,
        gpu: variant !== "cpu"
    });
    const port = la.pickRunnerPort(
        new Set([...(await takenPorts(placed.target.id))].filter((taken) => taken !== existing?.port)),
        existing?.port
    );
    if (port === null) return "ports";
    const [channel, known] = await Promise.all([
        engines.channelOf(engine.id).catch(() => releases.DEFAULT_CHANNEL),
        engines.knownReleases().catch(() => [])
    ]);
    const build = input.build ?? releases.nextBuild(channel, known);
    // An update the person pressed has the build it replaced to go back to.
    const fallback =
        channel.policy === "ask" && channel.change === "updated"
            ? (channel.previousBuild ?? la.LLAMA_BUILD)
            : releases.settledBuild(channel);
    const image = releases.engineImage(variant, build, known);
    const data = {
        draftTag: draft?.tag ?? null,
        port,
        image,
        args: argv as Prisma.InputJsonValue,
        status: "starting",
        code: null,
        onDemand: input.onDemand,
        startedById: input.actorId
    };
    const row = await prisma.polarLlamaRunner.upsert({
        where: { engineId_tag: { engineId: engine.id, tag } },
        create: { engineId: engine.id, tag, ...data },
        update: data,
        select: { id: true }
    });
    const spec = la.llamaSpec({
        project: la.runnerProject(engine.id, tag),
        image,
        args: argv,
        hostIp,
        hostPort: port,
        volume,
        gpu: variant === "cuda",
        devices: placement.devices,
        groupAdd: placement.groupAdd
    });
    const state = registry();
    state.checked.delete(keyOf(engine.id, tag));
    state.metrics.delete(keyOf(engine.id, tag));
    const started = withPorts(engine, (ports) => ports.composeUp(spec))
        .catch(async (error: unknown) => {
            console.warn("polar: a llama.cpp runner did not start:", error instanceof Error ? error.message : error);
            await setStatus(row.id, "failed", la.failureFromStart(error instanceof Error ? error.message : String(error)));
        })
        .finally(() => state.starting.delete(keyOf(engine.id, tag)));
    state.starting.set(keyOf(engine.id, tag), started);
    if (!input.build && releases.buildOfImage(image) !== fallback && channel.policy !== "pin") {
        void started
            .then(() => checkNewBuild(input, build, fallback))
            .catch((error: unknown) => {
                console.warn(
                    "polar: a new llama.cpp build was not checked:",
                    error instanceof Error ? error.message : error
                );
            });
    }
    return null;
}

/** Whether the runner of `tag` loads within the time an answer waits for it. */
async function loaded(engine: StartInput["engine"], tag: string): Promise<boolean> {
    const until = Date.now() + ON_DEMAND_WAIT_MS;
    while (Date.now() < until) {
        const runner = await runnerOf(engine.id, tag);
        if (!runner) return false;
        const status = await runnerStatus(engine, runner);
        if (status.state === "ready") return true;
        if (status.state === "failed") return false;
        await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
    return false;
}

async function checkNewBuild(input: StartInput, build: string, fallback: string): Promise<void> {
    const { engine, tag } = input;
    await engines.verifyBuild({
        engineId: engine.id,
        tag,
        build,
        fallback,
        ready: () => loaded(engine, tag),
        fetcher: async (url, init) => {
            const runner = await runnerOf(engine.id, tag);
            if (!runner) throw new Error("the model was unloaded");
            return runnerFetch(engine.id, runner.port)(url, init);
        },
        restart: async (previous) => {
            await startRunner({ ...input, build: previous });
            await registry().starting.get(keyOf(engine.id, tag));
        }
    });
}

/** What a runner wrote while loading, where llama.cpp states the memory it took. */
async function runnerOutput(engine: Pick<EngineRow, "id" | "ownerId">, tag: string): Promise<string> {
    let output = "";
    await withPorts(engine, (ports) =>
        ports.logs(
            la.runnerProject(engine.id, tag),
            (chunk: Buffer) => {
                if (output.length < 256_000) output += chunk.toString("utf8");
            },
            { tail: 1000 }
        )
    );
    return output;
}

/** Measure one loaded model now. Null when it is not ready or did not answer. */
export async function benchmarkRunner(
    engine: Pick<EngineRow, "id" | "ownerId">,
    tag: string
): Promise<engines.Benchmark | null> {
    const runner = await runnerOf(engine.id, tag);
    if (!runner || (await runnerStatus(engine, runner)).state !== "ready") return null;
    const build = releases.buildOfImage(runner.image);
    const memory = core.bufferBytes(await runnerOutput(engine, tag).catch(() => ""));
    return engines.measure(engine.id, tag, build, runnerFetch(engine.id, runner.port), memory);
}

/** Take one model's runner down. Its row stays, failed, when the server does not answer. */
export async function stopRunner(engine: Pick<EngineRow, "id" | "ownerId">, tag: string): Promise<LlamaRefusal | null> {
    const runner = await runnerOf(engine.id, tag);
    if (!runner) return null;
    await registry().starting.get(keyOf(engine.id, tag));
    try {
        await withPorts(engine, (ports) => ports.composeDown(la.runnerProject(engine.id, tag)));
    } catch (error) {
        console.warn("polar: a llama.cpp runner was not taken down:", error instanceof Error ? error.message : error);
        return "unreachable";
    }
    await prisma.polarLlamaRunner.deleteMany({ where: { id: runner.id } });
    registry().checked.delete(keyOf(engine.id, tag));
    registry().metrics.delete(keyOf(engine.id, tag));
    return null;
}

/** Every runner that reads `tag` - as its model or its draft - taken down, before the file goes. */
export async function stopRunnersReading(engine: Pick<EngineRow, "id" | "ownerId">, tag: string): Promise<void> {
    const runners = await runnersOn(engine.id).catch(() => []);
    for (const runner of runners) if (runner.tag === tag || runner.draftTag === tag) await stopRunner(engine, runner.tag);
}

/** Every runner of a model server taken down, when the server is turned off. */
export async function stopAllRunners(engine: Pick<EngineRow, "id" | "ownerId">): Promise<void> {
    for (const runner of await runnersOn(engine.id).catch(() => [])) await stopRunner(engine, runner.tag).catch(() => undefined);
    await prisma.polarLlamaRunner.deleteMany({ where: { engineId: engine.id } }).catch(() => undefined);
}

// ---- what it is doing ---------------------------------------------------------------------------

export type RunnerStatus = { readonly state: "starting" | "loading" | "ready" } | { readonly state: "failed"; readonly code: la.RunnerFailure };

const asFailure = (code: string | null): la.RunnerFailure =>
    (la.RUNNER_FAILURES as readonly string[]).includes(code ?? "") ? (code as la.RunnerFailure) : "exited";

/** What stopped a container that is not running, read from its last lines. */
async function whyStopped(engine: Pick<EngineRow, "id" | "ownerId">, project: string): Promise<la.RunnerFailure | "running" | "absent"> {
    return withPorts(engine, async (ports) => {
        let inspected: unknown;
        try {
            inspected = await ports.inspect(project);
        } catch {
            return "absent" as const;
        }
        const state = la.containerState(inspected);
        if (state.oom) return "memory";
        if (state.running) return "running" as const;
        let output = "";
        await ports
            .logs(
                project,
                (chunk: Buffer) => {
                    if (output.length < 64_000) output += chunk.toString("utf8");
                },
                { tail: 80 }
            )
            .catch(() => undefined);
        return la.failureFromOutput(output) ?? "exited";
    });
}

/** One runner's state now: its `/health`, else its container. Read at most every few seconds. */
export async function runnerStatus(engine: Pick<EngineRow, "id" | "ownerId">, runner: RunnerRow, now = Date.now()): Promise<RunnerStatus> {
    const state = registry();
    const key = keyOf(engine.id, runner.tag);
    const held = state.checked.get(key);
    if (held && now - held.at < CHECK_FRESH_MS) return held.status;
    const remember = (status: RunnerStatus): RunnerStatus => {
        state.checked.set(key, { at: now, status });
        return status;
    };
    if (runner.status === "failed") return remember({ state: "failed", code: asFailure(runner.code) });
    if (state.starting.has(key)) return remember({ state: "starting" });
    try {
        const response = await runnerFetch(engine.id, runner.port)("http://runner/health", { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
        await response.body?.cancel().catch(() => undefined);
        if (response.ok) {
            if (runner.status !== "ready") await setStatus(runner.id, "ready", null);
            return remember({ state: "ready" });
        }
        if (response.status === 503) return remember({ state: "loading" });
    } catch {
        // Not answering: its container says why.
    }
    const why = await whyStopped(engine, la.runnerProject(engine.id, runner.tag)).catch(() => "absent" as const);
    if (why === "running") return remember({ state: "loading" });
    if (why === "absent") {
        if (now - runner.createdAt.getTime() < START_GRACE_MS) return remember({ state: "starting" });
        await setStatus(runner.id, "failed", "exited");
        return remember({ state: "failed", code: "exited" });
    }
    await setStatus(runner.id, "failed", why);
    return remember({ state: "failed", code: why });
}

/** What one ready runner's `/metrics` says, read at most every few seconds. */
export async function runnerMetrics(engineId: string, runner: Pick<RunnerRow, "tag" | "port">, now = Date.now()): Promise<la.LlamaMetrics | null> {
    const state = registry();
    const key = keyOf(engineId, runner.tag);
    const held = state.metrics.get(key);
    if (held && now - held.at < METRICS_FRESH_MS) return held.metrics;
    try {
        const response = await runnerFetch(engineId, runner.port)("http://runner/metrics", { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
        if (!response.ok) return held?.metrics ?? null;
        const text = (await response.text()).slice(0, 256_000);
        const metrics = la.readLlamaMetrics(text);
        state.metrics.set(key, { at: now, metrics });
        return metrics;
    } catch {
        return held?.metrics ?? null;
    }
}

/**
 * A runner ready to answer for `tag`, started for this answer when it may be
 * and waited for while it loads. Null when it cannot answer: it is not
 * loaded and may not be loaded on demand, or did not become ready in time.
 */
export async function readyRunner(
    engine: Pick<EngineRow, "id" | "ownerId">,
    tag: string,
    start: (() => Promise<LlamaRefusal | null>) | null,
    signal?: AbortSignal | null
): Promise<RunnerRow | null> {
    let runner = await runnerOf(engine.id, tag);
    if (!runner || runner.status === "failed") {
        if (!start || (await start())) return null;
        runner = await runnerOf(engine.id, tag);
        if (!runner) return null;
    }
    const until = Date.now() + ON_DEMAND_WAIT_MS;
    for (;;) {
        registry().checked.delete(keyOf(engine.id, tag));
        const status = await runnerStatus(engine, runner);
        if (status.state === "ready") return runner;
        if (status.state === "failed" || Date.now() > until || signal?.aborted) return null;
        await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
}

/** Whether a model server's runner for `tag` would be let go now. Pure. */
export function idleExpired(
    runner: Pick<RunnerRow, "onDemand" | "createdAt">,
    setting: { idleMinutes: number } | undefined,
    lastUsed: number | undefined,
    keepAliveMinutes: number,
    now: number
): boolean {
    // Its own idle time; one started by an answer falls back to the server's.
    const minutes = setting && setting.idleMinutes > 0 ? setting.idleMinutes : runner.onDemand ? keepAliveMinutes : 0;
    if (minutes <= 0) return false;
    const since = Math.max(lastUsed ?? 0, runner.createdAt.getTime());
    return now - since > minutes * 60_000;
}

/** Let go of the runners idle past their time. */
export async function sweepRunners(
    engine: Pick<EngineRow, "id" | "ownerId">,
    settings: readonly { tag: string; idleMinutes: number }[],
    used: ReadonlyMap<string, number>,
    keepAliveMinutes: number,
    now = Date.now()
): Promise<void> {
    const byTag = new Map(settings.map((row) => [row.tag, row]));
    for (const runner of await runnersOn(engine.id)) {
        if (runner.status === "failed" || registry().starting.has(keyOf(engine.id, runner.tag))) continue;
        if (idleExpired(runner, byTag.get(runner.tag), used.get(runner.tag), keepAliveMinutes, now)) await stopRunner(engine, runner.tag);
    }
}

/** Whether `tag` is a model of this deployment's model servers at all. Pure. */
export function isRunnableTag(tag: string): boolean {
    return rows.isModelTag(tag) && !rows.isProfileTag(tag) && isHfRef(tag);
}
