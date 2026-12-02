/**
 * vLLM and SGLang on the deployment's model servers: one container per model
 * an administrator set to run on either, beside that server's Ollama, reading
 * the safetensors snapshot `snapshots.ts` downloaded into its models volume.
 *
 * A runner is a row of the same table llama.cpp's runners are, started on
 * the same ports and through the same deploy ports, so its state, its stop,
 * its idle time and its answers go through `llama.ts` unchanged; the image
 * it runs says which engine it is. Only the start differs: which machines may
 * run it (`servingRefusal`), the arguments (`servingArgs`) and the container
 * (`servingSpec`).
 *
 * Server-only.
 */

import * as llama from "./llama";
import * as la from "./llama-args";
import * as sa from "./serving-args";
import type * as params from "./params";
import { isSnapshotRef } from "./snapshot-ref";
import { prisma, type Prisma } from "@polaris/db";
import * as core from "@polaris/core";
import type { EngineRow } from "@/lib/polar/server-models/service";

export type ServingStartRefusal = sa.ServingRefusal | "not-downloaded" | "ports" | "unreachable" | "absent";

export interface ServingMachine {
    /** Why the machine cannot run vLLM or SGLang, or null when it can. */
    readonly refusal: sa.ServingRefusal | null;
    /** The NVIDIA cards, as the machine last reported them. */
    readonly cards: readonly sa.NvidiaCard[];
    /** The lowest compute capability among them, when reported. */
    readonly computeCapability: number | null;
    /** The container can be given the shared memory several cards need. */
    readonly sharedMemory: boolean;
}

/** What a model server's machine allows these engines, from its last GPU reading and its host daemon. */
export async function servingMachine(target: llama.PlacementTarget): Promise<ServingMachine> {
    const { gpuRefusal, machineSubjectOf } = await import("@/lib/deploy/gpu-service");
    const { machineGpus } = await import("@/lib/gpu/gpu-live");
    const { getCapabilities } = await import("@polaris/config");
    const reading = machineGpus(machineSubjectOf(target));
    const cards = (reading?.gpus ?? []).map((gpu) => ({
        name: gpu.name,
        memoryTotalBytes: gpu.memoryTotalBytes,
        computeCapability: gpu.computeCapability ?? null,
        driverVersion: gpu.driverVersion ?? null
    }));
    const swarm = target.runtime === "swarm";
    const local = target.kind === "local" || !target.hostId;
    const refusal = sa.servingRefusal({ cards, cardsUsable: gpuRefusal(target, cards.length > 0) === null, swarm });
    const capabilities = cards.map((card) => card.computeCapability).filter((value): value is number => typeof value === "number");
    return {
        refusal,
        cards,
        computeCapability: capabilities.length ? Math.min(...capabilities) : null,
        // Another server's compose file is written here and takes `shm_size`; this machine's daemon says.
        sharedMemory: !local || getCapabilities().shmSize === true
    };
}

/** The machine of one model server, as `servingMachine` reads it, or null when it has none. */
export async function servingMachineOf(engineId: string): Promise<ServingMachine | null> {
    const placed = await llama.engineTarget(engineId);
    return placed ? servingMachine(placed.target) : null;
}

export interface ServingStartInput {
    readonly actorId: string | null;
    readonly engine: Pick<EngineRow, "id" | "ownerId">;
    readonly ref: string;
    readonly kind: sa.ServingEngine;
    readonly load: params.LoadParams;
    readonly server: params.EngineSettings;
    readonly onDemand: boolean;
}

/**
 * Start one model's runner, in the background: the image is pulled and the
 * model read onto the cards while the screen says so. Refused when the
 * snapshot is not downloaded, when the machine's cards cannot run the engine,
 * or when the server has no port left.
 */
export async function startServingRunner(input: ServingStartInput): Promise<ServingStartRefusal | null> {
    const { engine, ref } = input;
    if (!isSnapshotRef(ref)) return "not-downloaded";
    const download = await prisma.polarModelDownload.findUnique({ where: { engineId_ref: { engineId: engine.id, ref } }, select: { phase: true } });
    if (download?.phase !== "done") return "not-downloaded";
    const placed = await llama.engineTarget(engine.id);
    if (!placed) return "absent";
    const machine = await servingMachine(placed.target);
    if (machine.refusal) return machine.refusal;
    const [volume, hostIp] = await Promise.all([llama.modelsVolume(placed.applicationId), llama.runnerHostIp(engine.id).catch(() => null)]);
    if (!volume || !hostIp) return "unreachable";
    const existing = await llama.runnerOf(engine.id, ref);
    const tensorParallel = sa.tensorParallel(machine.cards.length, null, machine.sharedMemory);
    const args = sa.servingArgs({
        engine: input.kind,
        ref,
        load: input.load,
        server: input.server,
        // The model's own context can be far more than the cards hold beside it: the planned one unless set.
        context: input.load.contextLength ?? core.PLANNED_CONTEXT_TOKENS,
        tensorParallel
    });
    const port = la.pickRunnerPort(
        new Set([...(await llama.takenPorts(placed.target.id))].filter((taken) => taken !== existing?.port)),
        existing?.port
    );
    if (port === null) return "ports";
    const image = sa.servingImage(input.kind);
    const data = {
        draftTag: null,
        port,
        image,
        args: args as Prisma.InputJsonValue,
        status: "starting",
        code: null,
        onDemand: input.onDemand,
        startedById: input.actorId
    };
    const row = await prisma.polarLlamaRunner.upsert({
        where: { engineId_tag: { engineId: engine.id, tag: ref } },
        create: { engineId: engine.id, tag: ref, ...data },
        update: data,
        select: { id: true }
    });
    const spec = sa.servingSpec({
        engine: input.kind,
        project: la.runnerProject(engine.id, ref),
        args,
        hostIp,
        hostPort: port,
        volume,
        shmSizeMb: tensorParallel > 1 ? sa.SHARED_MEMORY_MB : null
    });
    llama.trackStart(
        engine.id,
        ref,
        llama
            .withPorts(engine, (ports) => ports.composeUp(spec))
            .catch(async (error: unknown) => {
                console.warn(`polar: a ${input.kind} runner did not start:`, error instanceof Error ? error.message : error);
                await llama.setStatus(row.id, "failed", la.failureFromStart(error instanceof Error ? error.message : String(error)));
            })
    );
    return null;
}
