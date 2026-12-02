/**
 * The pure half of running a model with vLLM or SGLang: which image, whether
 * the machine's cards can run it at all, which flags, the container that runs
 * them, and what the server says about itself in words the screen can say.
 *
 * Both engines hold the whole model in the cards' memory - neither offloads
 * layers to the processor the way llama.cpp does - and split it across every
 * NVIDIA card of the machine with tensor parallelism. They read the
 * safetensors snapshot `snapshot.ts` downloaded into the model server's models
 * volume, by a path this module builds from a checked reference, never from
 * anything a person typed.
 *
 * Flag names are those of the pinned releases' own documentation
 * (https://docs.vllm.ai/en/stable/cli/serve.html,
 * https://docs.sglang.ai/advanced_features/server_arguments.html).
 *
 * Pure: imports only types and other pure modules.
 */

import { isIP } from "node:net";
import { RUNNER_PORTS, type RunnerFailure } from "./llama-args";
import type { ComposeSpec } from "@polaris/deploy";
import type { EngineSettings, LoadParams } from "./params";
import { isSnapshotRef, snapshotPath, SNAPSHOT_MOUNT } from "./snapshot-ref";

export const SERVING_ENGINES = ["vllm", "sglang"] as const;
export type ServingEngine = (typeof SERVING_ENGINES)[number];

/**
 * The published images, each its project's own (Docker Hub `vllm` and
 * `lmsysorg` are the accounts the projects' install guides pull from), at a
 * release two weeks old or more when chosen, pinned by the multi-arch index
 * digest the registry answers for that tag.
 */
export const SERVING_IMAGES: Record<ServingEngine, { readonly repo: string; readonly tag: string; readonly digest: string }> = {
    vllm: { repo: "vllm/vllm-openai", tag: "v0.34.0", digest: "sha256:20fdb089454afbb324efa4110a2c025ff7b27cc1a086e07aa580b18df8ad1ce1" },
    sglang: { repo: "lmsysorg/sglang", tag: "v0.5.23", digest: "sha256:f832b5c39559c9caa900b22ad37c76fcce66470676855c42052102c537812f1f" }
};

/** The image of one engine, pinned by tag and digest. Pure. */
export function servingImage(engine: ServingEngine): string {
    const image = SERVING_IMAGES[engine];
    return `${image.repo}:${image.tag}@${image.digest}`;
}

/** The serving engine an image is, or null for any other image (a llama.cpp runner). Pure. */
export function servingEngineOfImage(image: string): ServingEngine | null {
    return SERVING_ENGINES.find((engine) => image.startsWith(`${SERVING_IMAGES[engine].repo}:`)) ?? null;
}

// ---- which machines -------------------------------------------------------------------

/**
 * Both images are built on CUDA 13.0 (`CUDA_VERSION` in their configuration)
 * for compute capabilities 7.5 and up (`TORCH_CUDA_ARCH_LIST`, Turing and
 * newer). CUDA 13.0 needs NVIDIA's R580 driver or newer on the host; vLLM
 * turns its forward-compatibility libraries off (`VLLM_ENABLE_CUDA_COMPATIBILITY=0`),
 * so an older driver cannot run it on any card.
 */
export const MIN_COMPUTE_CAPABILITY = 7.5;
export const MIN_DRIVER_MAJOR = 580;

/** Why a machine cannot run vLLM or SGLang; the screen words each. */
export type ServingRefusal = "no-nvidia" | "cards-unusable" | "swarm" | "compute" | "driver";

export interface NvidiaCard {
    readonly name?: string;
    readonly memoryTotalBytes?: number | null;
    /** `nvidia-smi --query-gpu=compute_cap`, when the machine reported it. */
    readonly computeCapability?: number | null;
    /** `nvidia-smi --query-gpu=driver_version`, when the machine reported it. */
    readonly driverVersion?: string | null;
}

/** The driver's major version, or null when it is not a version. Pure. */
export function driverMajor(version: string | null | undefined): number | null {
    const match = /^(\d{2,4})(?:\.\d+)*$/.exec(version?.trim() ?? "");
    return match ? Number(match[1]) : null;
}

/**
 * Whether the machine can run these engines: an NVIDIA card a container can be
 * handed, not on a swarm stack, every card new enough, and a driver new
 * enough. What the machine did not report (an older host daemon or server
 * probe) is not held against it: the runner's own output says so if it
 * fails (`servingFailureFromOutput`). Pure.
 */
export function servingRefusal(input: { readonly cards: readonly NvidiaCard[]; readonly cardsUsable: boolean; readonly swarm: boolean }): ServingRefusal | null {
    if (input.cards.length === 0) return "no-nvidia";
    if (input.swarm) return "swarm";
    if (!input.cardsUsable) return "cards-unusable";
    if (input.cards.some((card) => typeof card.computeCapability === "number" && card.computeCapability < MIN_COMPUTE_CAPABILITY)) return "compute";
    if (input.cards.some((card) => {
        const major = driverMajor(card.driverVersion);
        return major !== null && major < MIN_DRIVER_MAJOR;
    })) return "driver";
    return null;
}

/**
 * How many cards one model is split across: the largest power of two the
 * machine has - what both engines' tensor parallelism takes - and, when the
 * model's attention heads are known, one that divides them. One where the
 * container cannot be given shared memory for the cards to talk through. Pure.
 */
export function tensorParallel(cards: number, attentionHeads: number | null, sharedMemory: boolean): number {
    if (!sharedMemory || cards < 2) return 1;
    let size = 1;
    while (size * 2 <= Math.min(cards, 16)) size *= 2;
    while (size > 1 && attentionHeads !== null && attentionHeads > 0 && attentionHeads % size !== 0) size /= 2;
    return size;
}

// ---- the flags -------------------------------------------------------------------------

/** The port each engine listens on inside its container: its own default. */
export const SERVING_PORT: Record<ServingEngine, number> = { vllm: 8000, sglang: 30000 };

/** The share of each card's memory an engine may take: the weights, the KV cache, its buffers. */
export const GPU_MEMORY_SHARE = 0.9;

/** Shared memory a multi-card runner is given, in MiB: what the cards exchange tensors through. */
export const SHARED_MEMORY_MB = 16 * 1024;

export interface ServingLaunch {
    readonly engine: ServingEngine;
    /** The model's snapshot reference (`snapshot.ts`), also the name it answers to. */
    readonly ref: string;
    readonly load: LoadParams;
    readonly server: Pick<EngineSettings, "kvCacheType" | "parallel">;
    /** The context one answer gets; null leaves the model's own. */
    readonly context: number | null;
    readonly tensorParallel: number;
}

const clampInt = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, Math.trunc(value)));

/**
 * Every argument one runner is started with, as an array. vLLM's image runs
 * `vllm serve` itself, so its arguments start at the model; SGLang's runs
 * whatever command it is given behind NVIDIA's entrypoint, so its own server
 * is named. Each number is clamped again here, and a reference that is not a
 * snapshot's throws. Pure.
 */
export function servingArgs(launch: ServingLaunch): string[] {
    if (!isSnapshotRef(launch.ref)) throw new Error("not a snapshot reference");
    const path = snapshotPath(launch.ref);
    const tp = clampInt(launch.tensorParallel, 1, 16);
    // Answers worked on at once: the server's setting, which batching makes cheap.
    const parallel = clampInt(Math.max(launch.server.parallel, 1) * 16, 16, 256);
    const context = launch.context === null ? null : clampInt(launch.context, 512, 1_048_576);
    // A quantized KV cache is FP8 on these engines: q8_0 and q4_0 both mean "smaller than f16".
    const fp8Cache = (launch.load.kvCacheType ?? launch.server.kvCacheType) !== "f16";
    const seed = launch.load.seed !== undefined && launch.load.seed >= 0 ? String(clampInt(launch.load.seed, 0, 2_147_483_647)) : null;
    if (launch.engine === "vllm") {
        const args = [
            path,
            "--host", "0.0.0.0",
            "--port", String(SERVING_PORT.vllm),
            "--served-model-name", launch.ref,
            "--gpu-memory-utilization", String(GPU_MEMORY_SHARE),
            "--tensor-parallel-size", String(tp),
            "--max-num-seqs", String(parallel)
        ];
        if (context !== null) args.push("--max-model-len", String(context));
        if (fp8Cache) args.push("--kv-cache-dtype", "fp8");
        if (seed !== null) args.push("--seed", seed);
        return args;
    }
    const args = [
        "python3", "-m", "sglang.launch_server",
        "--model-path", path,
        "--host", "0.0.0.0",
        "--port", String(SERVING_PORT.sglang),
        "--served-model-name", launch.ref,
        "--mem-fraction-static", String(GPU_MEMORY_SHARE - 0.02),
        "--tp-size", String(tp),
        "--max-running-requests", String(parallel)
    ];
    if (context !== null) args.push("--context-length", String(context));
    if (fp8Cache) args.push("--kv-cache-dtype", "fp8_e5m2");
    if (seed !== null) args.push("--random-seed", seed);
    return args;
}

/** The context a runner was started with, read back from its arguments. Pure. */
export function servingContext(args: readonly string[]): number | null {
    for (const flag of ["--max-model-len", "--context-length"]) {
        const at = args.indexOf(flag);
        const value = at >= 0 ? Number(args[at + 1]) : NaN;
        if (Number.isFinite(value) && value > 0) return value;
    }
    return null;
}

// ---- the container -------------------------------------------------------------------

/**
 * The container one runner is: the pinned image, every NVIDIA card of the
 * machine (`gpus: all`, the way a GPU app gets them), the model server's
 * models volume mounted by its exact name and never owned, and its port
 * published on one private address only. Shared memory is set where the
 * machine's engine takes it; without it the runner keeps to one card. Pure.
 */
export function servingSpec(input: {
    readonly engine: ServingEngine;
    readonly project: string;
    readonly args: readonly string[];
    readonly hostIp: string;
    readonly hostPort: number;
    readonly volume: string;
    /** MiB of shared memory, or null where the machine's engine cannot be told. */
    readonly shmSizeMb: number | null;
}): ComposeSpec {
    if (isIP(input.hostIp) === 0 || input.hostIp === "0.0.0.0" || input.hostIp === "::") throw new Error("a runner is published on one address");
    if (!Number.isInteger(input.hostPort) || input.hostPort < RUNNER_PORTS.start || input.hostPort > RUNNER_PORTS.end) throw new Error("not a runner port");
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(input.project)) throw new Error("not a runner name");
    return {
        project: input.project,
        services: [
            {
                name: input.project,
                image: servingImage(input.engine),
                pullPolicy: "missing",
                env: {
                    // Everything is on the volume: nothing is fetched from the Hub at start.
                    HF_HUB_OFFLINE: "1",
                    // Usage reporting to the projects, off.
                    VLLM_NO_USAGE_STATS: "1",
                    DO_NOT_TRACK: "1"
                },
                ports: [{ host: input.hostPort, container: SERVING_PORT[input.engine], protocol: "tcp", hostIp: input.hostIp }],
                volumes: [{ source: input.volume, target: SNAPSHOT_MOUNT, kind: "volume" }],
                labels: { "polaris.role": `polar-${input.engine}` },
                command: [...input.args],
                networks: [],
                restart: "on-failure:2",
                gpus: "all",
                ...(input.shmSizeMb !== null ? { shmSizeMb: Math.min(Math.max(64, Math.trunc(input.shmSizeMb)), 65_536) } : {})
            }
        ],
        volumes: [],
        networks: [],
        externalVolumes: [input.volume]
    };
}

// ---- what the server says --------------------------------------------------------------

/** Why a runner stopped, in a word the screen says: llama.cpp's words, two of them these engines' own. */
export type ServingFailure = Exclude<RunnerFailure, "draft">;

/** What the end of a vLLM or SGLang runner's output says went wrong, or null when it says nothing known. Pure. */
export function servingFailureFromOutput(text: string): ServingFailure | null {
    const lower = text.toLowerCase();
    if (/cuda driver version is insufficient|driver version is insufficient|requires a newer driver|nvidia driver on your system is too old/.test(lower)) return "driver";
    if (/no kernel image is available|compute capability .* (is )?(not supported|too low|below)|requires (a )?(gpu|device) with compute capability|sm_\d+ is not compatible/.test(lower)) return "compute";
    if (/out of memory|outofmemoryerror|no available memory for the cache blocks|not enough memory|insufficient memory|larger than the maximum number of tokens that can be stored in kv cache|cannot allocate memory/.test(lower)) return "memory";
    if (/model architectures? .*(are|is) not supported|not supported for now|unsupported model architecture|model type .* not recognized/.test(lower)) return "architecture";
    if (/address already in use|could not bind/.test(lower)) return "port";
    if (/no cuda gpus are available|cuda error|nccl error|found no nvidia driver|failed to infer device type/.test(lower)) return "gpu";
    if (/no such file|does not appear to have a file|can't load|cannot find|is not a local folder/.test(lower)) return "file";
    if (/error in model execution|failed to load|error loading|exception in worker/.test(lower)) return "load";
    return null;
}
