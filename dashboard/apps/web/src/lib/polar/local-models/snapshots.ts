/**
 * Safetensors snapshots from Hugging Face onto the deployment's model
 * servers, for vLLM and SGLang: started, paused, resumed, canceled and
 * removed from the Downloads tab, like the GGUF downloads beside them.
 *
 * - The repository is read again here, so its files, sizes, hashes and commit
 *   are the Hub's, never the request's (`snapshot.planDownload`).
 * - A server takes a snapshot only while its free disk holds it and every
 *   download already under way there, and runs one at a time.
 * - The download is a container on the model server's own machine
 *   (`snapshot.downloadSpec`), writing into its models volume; what it says
 *   is read from the end of its output whenever the screen asks, and kept in
 *   the download's row, so a restart of the dashboard loses nothing - the
 *   container keeps going, and the next read picks it up.
 * - A gated model is downloaded with the Hugging Face token from Settings'
 *   AI providers, when there is one; without it the download is refused
 *   before it starts, saying so.
 *
 * Server-only.
 */

import * as la from "./llama-args";
import * as llama from "./llama";
import { prisma } from "@polaris/db";
import * as machine from "./download";
import * as snapshot from "./snapshot";
import * as refs from "./snapshot-ref";
import { servingMachineOf } from "./serving";
import { hfSnapshotRepo } from "./hf-service";
import * as runtimes from "./canirun/runtimes";
import { engineOn, serverHardwareOf, type EngineRow } from "@/lib/polar/server-models/service";

export type SnapshotRefusal = "absent" | "unreachable" | "not-found" | "blocked" | "disk" | "busy" | "rate-limited" | "unavailable" | "gated" | "gpu";

/** How often one download's container is read, at most. */
const READ_EVERY_MS = 3_000;
/** A download with no container this long after it was asked for did not start. */
const START_GRACE_MS = 5 * 60_000;

interface Registry {
    read: Map<string, number>;
    starting: Map<string, Promise<void>>;
}

const REGISTRY = Symbol.for("polaris.polar.local-models.snapshots");

function registry(): Registry {
    const holder = globalThis as { [REGISTRY]?: Registry };
    holder[REGISTRY] ??= { read: new Map(), starting: new Map() };
    return holder[REGISTRY];
}

/** Forget everything held in memory. For tests. */
export function resetSnapshotState(): void {
    const holder = globalThis as { [REGISTRY]?: Registry };
    delete holder[REGISTRY];
}

const keyOf = (engineId: string, ref: string) => `${engineId}\n${ref}`;

/** The Hugging Face token from Settings' AI providers, when it is set and on. */
async function hubToken(): Promise<string | null> {
    const { getIntegrationSecret, getIntegrationState } = await import("@/lib/integration-service");
    const state = await getIntegrationState("huggingface").catch(() => null);
    if (!state?.enabled || !state.hasSecret) return null;
    const token = await getIntegrationSecret("huggingface").catch(() => null);
    return token && /^[A-Za-z0-9_-]{8,256}$/.test(token.trim()) ? token.trim() : null;
}

async function placement(engine: Pick<EngineRow, "id">): Promise<{ volume: string } | null> {
    const placed = await llama.engineTarget(engine.id);
    if (!placed) return null;
    const volume = await llama.modelsVolume(placed.applicationId);
    return volume ? { volume } : null;
}

/** Bring one download's container up, in the background, failing its row when it cannot. */
function launch(engine: Pick<EngineRow, "id" | "ownerId">, rowId: string, ref: string, spec: Parameters<typeof snapshot.downloadSpec>[0]): void {
    const state = registry();
    const work = llama
        .withPorts(engine, async (ports) => {
            await ports.composeDown(spec.project).catch(() => undefined);
            await ports.composeUp(snapshot.downloadSpec(spec));
        })
        .catch(async (error: unknown) => {
            console.warn("polar: a snapshot download did not start:", error instanceof Error ? error.message : error);
            await prisma.polarModelDownload.updateMany({ where: { id: rowId }, data: { phase: "failed", code: "registry" } }).catch(() => undefined);
        })
        .finally(() => state.starting.delete(keyOf(engine.id, ref)));
    state.starting.set(keyOf(engine.id, ref), work);
}

/** What the downloads under way on a server still have to write. */
async function pendingOn(engineId: string, except: string | null): Promise<number> {
    const rows = await prisma.polarModelDownload.findMany({
        where: { engineId, phase: { in: ["queued", "downloading", "verifying"] } },
        select: { ref: true, sizeBytes: true, receivedBytes: true },
        take: 50
    });
    return rows.filter((row) => row.ref !== except).reduce((sum, row) => sum + Math.max(0, Number(row.sizeBytes) - Number(row.receivedBytes)), 0);
}

/**
 * Start downloading one repository's snapshot onto a server, at its newest
 * commit. The engine that will run it is chosen now, as the comparison says
 * for this model and this machine, and kept as the model's setting, which an
 * administrator changes in its settings.
 */
export async function startSnapshot(actorId: string, serverId: string, repoId: unknown): Promise<SnapshotRefusal | null> {
    const engine = await engineOn(serverId);
    if (!engine || engine.status !== "running") return "absent";
    const servingMachine = await servingMachineOf(engine.id);
    if (!servingMachine || servingMachine.refusal) return "gpu";
    const repo = await hfSnapshotRepo(actorId, repoId);
    if (repo === "not-found" || repo === "rate-limited" || repo === "unavailable") return repo;
    const plan = snapshot.planDownload(repo);
    if (!plan) return "blocked";
    const token = await hubToken();
    if (repo.gated && !token) return "gated";
    const ref = refs.snapshotRef(repo.id, repo.revision);
    const active = await prisma.polarModelDownload.findFirst({
        where: { engineId: engine.id, phase: { in: ["queued", "downloading", "verifying"] }, ref: { contains: "@" } },
        select: { ref: true }
    });
    if (active && active.ref !== ref) return "busy";
    const existing = await prisma.polarModelDownload.findUnique({ where: { engineId_ref: { engineId: engine.id, ref } }, select: { phase: true, receivedBytes: true } });
    if (existing?.phase === "done" || (existing && machine.ACTIVE.has(existing.phase as machine.DownloadPhase))) return null;
    const hardware = await serverHardwareOf(serverId);
    const refusal = machine.admitDownload({
        freeDiskBytes: hardware?.freeDiskBytes,
        sizeBytes: Math.max(0, repo.totalBytes - Number(existing?.receivedBytes ?? 0)),
        pendingBytes: await pendingOn(engine.id, ref)
    });
    if (refusal) return refusal;
    const placed = await placement(engine);
    if (!placed) return "unreachable";
    const row = await prisma.polarModelDownload.upsert({
        where: { engineId_ref: { engineId: engine.id, ref } },
        create: { engineId: engine.id, ref, repo: repo.id, quant: repo.format.toUpperCase(), sizeBytes: BigInt(repo.totalBytes), sha256: null, phase: "downloading", startedById: actorId },
        update: { phase: "downloading", code: null, sizeBytes: BigInt(repo.totalBytes), startedById: actorId },
        select: { id: true }
    });
    // The faster of the two for this model, unless an administrator already chose.
    const kind = runtimes.chooseRuntime("text", "nvidia", ["vllm", "sglang"], { eligible: true, fitsWhole: true, agentic: runtimes.isAgentic(repo.uses) }).here;
    await prisma.polarServerModelSetting
        .upsert({
            where: { engineId_tag: { engineId: engine.id, tag: ref } },
            create: { engineId: engine.id, tag: ref, engine: kind ?? "vllm", updatedById: actorId },
            update: {},
            select: { id: true }
        })
        .catch(() => undefined);
    launch(engine, row.id, ref, { project: snapshot.downloadProject(engine.id, ref), ref, plan, volume: placed.volume, token: repo.gated ? token : null });
    return null;
}

/** Read one download's container and write what it says into its row. At most every few seconds. */
async function refresh(engine: Pick<EngineRow, "id" | "ownerId">, row: { id: string; ref: string; phase: string; updatedAt: Date }, now: number): Promise<void> {
    const state = registry();
    const key = keyOf(engine.id, row.ref);
    if (state.starting.has(key) || now - (state.read.get(key) ?? 0) < READ_EVERY_MS) return;
    state.read.set(key, now);
    const project = snapshot.downloadProject(engine.id, row.ref);
    const read = await llama
        .withPorts(engine, async (ports) => {
            let inspected: unknown;
            try {
                inspected = await ports.inspect(project);
            } catch {
                return { absent: true as const };
            }
            let output = "";
            await ports
                .logs(project, (chunk: Buffer) => {
                    if (output.length < 64_000) output += chunk.toString("utf8");
                }, { tail: 30 })
                .catch(() => undefined);
            const container = la.containerState(inspected);
            return { absent: false as const, running: container.running, progress: snapshot.readProgress(output) };
        })
        .catch(() => null);
    if (!read) return;
    if (read.absent) {
        // Never came up: failed once its grace is over.
        if (now - row.updatedAt.getTime() > START_GRACE_MS) {
            await prisma.polarModelDownload.updateMany({ where: { id: row.id, phase: row.phase }, data: { phase: "failed", code: "offline" } });
        }
        return;
    }
    const progress = read.progress;
    if (read.running) {
        if (progress && progress.state === "running") {
            await prisma.polarModelDownload.updateMany({ where: { id: row.id }, data: { receivedBytes: BigInt(progress.received), phase: "downloading" } });
        }
        return;
    }
    // It exited: done, failed, or stopped with nothing said.
    const done = progress?.state === "done";
    const code = progress?.state === "failed" ? progress.code : "offline";
    await prisma.polarModelDownload.updateMany({
        where: { id: row.id },
        data: done ? { phase: "done", code: null, receivedBytes: BigInt(progress.received) } : { phase: "failed", code }
    });
    await llama.withPorts(engine, (ports) => ports.composeDown(project)).catch(() => undefined);
}

/** Bring every snapshot download of a server up to date with its container. */
export async function refreshSnapshots(engine: Pick<EngineRow, "id" | "ownerId">, now = Date.now()): Promise<void> {
    const rows = await prisma.polarModelDownload.findMany({
        where: { engineId: engine.id, phase: { in: ["queued", "downloading", "verifying"] } },
        select: { id: true, ref: true, phase: true, updatedAt: true },
        take: 20
    });
    await Promise.all(rows.filter((row) => refs.isSnapshotRef(row.ref)).map((row) => refresh(engine, row, now).catch(() => undefined)));
}

/** Pause, resume or cancel one snapshot download. */
export async function controlSnapshot(serverId: string, ref: string, step: "pause" | "resume" | "cancel"): Promise<SnapshotRefusal | null> {
    const engine = await engineOn(serverId);
    if (!engine) return "absent";
    const row = await prisma.polarModelDownload.findUnique({
        where: { engineId_ref: { engineId: engine.id, ref } },
        select: { id: true, repo: true, phase: true, sizeBytes: true, receivedBytes: true, startedById: true }
    });
    if (!row) return "not-found";
    const project = snapshot.downloadProject(engine.id, ref);
    await registry().starting.get(keyOf(engine.id, ref));
    if (step === "pause") {
        if (!machine.ACTIVE.has(row.phase as machine.DownloadPhase)) return null;
        await llama.withPorts(engine, (ports) => ports.composeDown(project)).catch(() => undefined);
        await prisma.polarModelDownload.updateMany({ where: { id: row.id }, data: { phase: "paused" } });
        return null;
    }
    if (step === "resume") {
        if (row.phase !== "paused" && row.phase !== "failed") return null;
        if (engine.status !== "running") return "absent";
        // Read again: the commit is the reference's, the token today's.
        const repo = await hfSnapshotRepo(row.startedById ?? engine.ownerId, row.repo);
        if (typeof repo === "string") return repo;
        const read = refs.readSnapshotRef(ref);
        if (!read || repo.revision !== read.revision) return "not-found";
        const plan = snapshot.planDownload(repo);
        if (!plan) return "blocked";
        const token = await hubToken();
        if (repo.gated && !token) return "gated";
        const hardware = await serverHardwareOf(serverId);
        const refusal = machine.admitDownload({
            freeDiskBytes: hardware?.freeDiskBytes,
            sizeBytes: Math.max(0, Number(row.sizeBytes) - Number(row.receivedBytes)),
            pendingBytes: await pendingOn(engine.id, ref)
        });
        if (refusal) return refusal;
        const placed = await placement(engine);
        if (!placed) return "unreachable";
        await prisma.polarModelDownload.updateMany({ where: { id: row.id }, data: { phase: "downloading", code: null } });
        launch(engine, row.id, ref, { project, ref, plan, volume: placed.volume, token: repo.gated ? token : null });
        return null;
    }
    await llama.withPorts(engine, (ports) => ports.composeDown(project)).catch(() => undefined);
    await prisma.polarModelDownload.deleteMany({ where: { id: row.id } });
    await removeFiles(engine, ref);
    return null;
}

/** Delete one snapshot's folder from the models volume, in the background, with a container that exits once done. */
async function removeFiles(engine: Pick<EngineRow, "id" | "ownerId">, ref: string): Promise<void> {
    const placed = await placement(engine).catch(() => null);
    if (!placed) return;
    const project = `${snapshot.downloadProject(engine.id, ref)}-rm`;
    void llama
        .withPorts(engine, async (ports) => {
            await ports.composeUp(snapshot.downloadSpec({ project, ref, plan: null, volume: placed.volume, token: null, remove: true }));
            // Its whole work is one delete: give it a minute, then take it down.
            for (let waited = 0; waited < 60; waited += 2) {
                await new Promise((resolve) => setTimeout(resolve, 2_000));
                const state = la.containerState(await ports.inspect(project).catch(() => null));
                if (!state.running) break;
            }
            await ports.composeDown(project);
        })
        .catch((error: unknown) => console.warn("polar: a snapshot's files were not removed:", error instanceof Error ? error.message : error));
}

/** Every finished snapshot on a server: the models vLLM and SGLang can run there. */
export async function snapshotsOn(engineId: string): Promise<{ ref: string; repo: string; format: string; sizeBytes: number }[]> {
    const rows = await prisma.polarModelDownload.findMany({
        where: { engineId, phase: "done", ref: { contains: "@" } },
        select: { ref: true, repo: true, quant: true, sizeBytes: true },
        orderBy: { createdAt: "asc" },
        take: 100
    });
    return rows.filter((row) => refs.isSnapshotRef(row.ref)).map((row) => ({ ref: row.ref, repo: row.repo, format: row.quant, sizeBytes: Number(row.sizeBytes) }));
}

/** Remove one finished snapshot: its runner, its settings and its files. */
export async function removeSnapshot(serverId: string, ref: string): Promise<SnapshotRefusal | null> {
    if (!refs.isSnapshotRef(ref)) return "not-found";
    const engine = await engineOn(serverId);
    if (!engine) return "absent";
    const runner = await llama.runnerOf(engine.id, ref);
    if (runner && (await llama.stopRunner(engine, ref))) return "unreachable";
    await prisma.polarServerModelSetting.deleteMany({ where: { engineId: engine.id, tag: ref } }).catch(() => undefined);
    await prisma.polarModelDownload.deleteMany({ where: { engineId: engine.id, ref } });
    await removeFiles(engine, ref);
    return null;
}

