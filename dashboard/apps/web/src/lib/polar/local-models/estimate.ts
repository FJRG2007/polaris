/**
 * What one quantization of a Hub GGUF repository would be on one machine,
 * before anything is downloaded: whether it fits, is tight or does not fit,
 * how fast it would answer, the graphics and system memory it takes, the disk
 * it needs against what is free, and the longest context the machine holds
 * for it. Then which quantization to offer first.
 *
 * Built on `fit.ts` (the memory model and the speed class), with two things on
 * top: a load split between the card and system memory, or one that leaves
 * less than `HEADROOM_BYTES` free where it runs, is tight, not a fit - the
 * layers on the processor are slow, and the system, the browser and the
 * runtime's own buffers share that memory, so a model at the edge pages or
 * fails to load - and the
 * recommendation weighs quality against speed instead of taking the largest
 * file that squeezes in.
 *
 * Every figure is an estimate; the screen says so.
 *
 * Pure.
 */

import type * as core from "@polaris/core";
import type { KvCacheType } from "./params";
import type { HfQuant, HfRepo } from "./hf";
import { MAX_CONTEXT, MIN_CONTEXT } from "./params";
import {
    estimateLoad,
    gpuBudgetFor,
    maxContextThatFits,
    memoryNeeded,
    type FitEngine
} from "./fit";

const GIB = 1024 ** 3;
/** Free memory a load must leave, beyond the share `fit.ts` already holds back, to count as a fit rather than tight. */
export const HEADROOM_BYTES = 0.75 * GIB;
/** Disk a download must leave free beside the file: the same rule the server and the desktop app admit by. */
export const DISK_SPARE_BYTES = GIB;
const DISK_MARGIN = 1.05;
const RAM_SHARE = 0.7;
/** Quantizations below this lose too much to be offered first while a larger one fits. */
const LOWEST_PREFERRED_BITS = 4;
/** Above this the file grows faster than the answers improve: offered first only when nothing smaller fits. */
const HIGHEST_PREFERRED_BITS = 6.6;

export type Verdict = "fits" | "tight" | "no";

export interface QuantEstimate {
    readonly quant: string;
    readonly verdict: Verdict;
    /** Estimated output tokens a second; 0 when it does not fit. */
    readonly tokensPerSecond: number;
    readonly placement: core.FitEstimate["placement"];
    /** Whether it fits in memory at all; false is "too big", true with verdict "no" is "too slow". */
    readonly memoryFits: boolean;
    /** Memory the load takes in all, and the share of it on the graphics card(s). */
    readonly memoryBytes: number;
    readonly vramBytes: number;
    readonly ramBytes: number;
    /** What the download writes, and what the target has free (null when it has not said). */
    readonly diskNeededBytes: number;
    readonly diskFreeBytes: number | null;
    readonly diskOk: boolean;
    /** The longest context the target holds for it, capped at what the model was trained for; 0 when none. */
    readonly maxContext: number;
    /** Why this file cannot be downloaded here, or null. */
    readonly blocked: HfQuant["blocked"];
}

/** The engine a Hub file is rated on: the one handed more of the machine's cards. Pure. */
export function engineFor(hardware: core.LocalHardware): FitEngine {
    return gpuBudgetFor(hardware, "llamacpp").bytes > gpuBudgetFor(hardware, "ollama").bytes
        ? "llamacpp"
        : "ollama";
}

/** Whether `sizeBytes` more fits on a disk with `freeBytes`. Unknown free space is not a refusal. Pure. */
export function diskFits(freeBytes: number | null | undefined, sizeBytes: number): boolean {
    return (
        freeBytes === null ||
        freeBytes === undefined ||
        freeBytes >= sizeBytes * DISK_MARGIN + DISK_SPARE_BYTES
    );
}

/** One quantization on one machine at one context. Pure. */
export function estimateQuant(
    repo: Pick<HfRepo, "paramsB" | "projector" | "contextLength">,
    quant: Pick<HfQuant, "quant" | "sizeBytes" | "blocked">,
    hardware: core.LocalHardware,
    context: number,
    kvCacheType: KvCacheType = "f16",
    engine: FitEngine = engineFor(hardware)
): QuantEstimate {
    const planned = Math.max(MIN_CONTEXT, Math.min(context, repo.contextLength ?? MAX_CONTEXT));
    const input = {
        weightsBytes: quant.sizeBytes,
        paramsB: repo.paramsB,
        projectorBytes: repo.projector?.sizeBytes ?? 0,
        kvCacheType
    };
    const load = estimateLoad({ ...input, context: planned }, hardware, engine);
    const memory = memoryNeeded({ ...input, context: planned }).total;
    const gpu = gpuBudgetFor(hardware, engine).bytes;
    const unified = hardware.gpus.some((entry) => entry.unified && entry.vendor === "apple");
    const total = Math.round(memory);
    const vram =
        load.fit === "no"
            ? 0
            : load.placement === "gpu"
              ? total
              : Math.round(total * load.gpuShare);
    const ram = load.fit === "no" || !unified ? total - vram : 0;
    // Where it runs, the room that is left once it is loaded.
    const room =
        load.placement === "gpu" ? gpu - memory : gpu + hardware.ramBytes * RAM_SHARE - memory;
    const verdict: Verdict =
        load.fit === "no"
            ? "no"
            : load.fit === "slow" || load.placement === "split" || room < HEADROOM_BYTES
              ? "tight"
              : "fits";
    const diskNeeded = quant.sizeBytes + (repo.projector?.sizeBytes ?? 0);
    const most = maxContextThatFits(input, hardware, engine);
    return {
        quant: quant.quant,
        verdict,
        tokensPerSecond: load.fit === "no" ? 0 : load.tokensPerSecond,
        placement: load.placement,
        // `estimateLoad` answers 0 tokens a second only when the load finds no room.
        memoryFits: load.tokensPerSecond > 0,
        memoryBytes: total,
        vramBytes: vram,
        ramBytes: ram,
        diskNeededBytes: diskNeeded,
        diskFreeBytes: hardware.freeDiskBytes ?? null,
        diskOk: diskFits(hardware.freeDiskBytes, diskNeeded),
        maxContext: most > 0 ? Math.min(most, repo.contextLength ?? most) : 0,
        blocked: quant.blocked
    };
}

/** Every quantization of a repository on one machine. Pure. */
export function estimateRepo(
    repo: Pick<HfRepo, "paramsB" | "projector" | "contextLength" | "quants">,
    hardware: core.LocalHardware,
    context: number,
    kvCacheType: KvCacheType = "f16"
): QuantEstimate[] {
    const engine = engineFor(hardware);
    return repo.quants.map((quant) =>
        estimateQuant(repo, quant, hardware, context, kvCacheType, engine)
    );
}

const VERDICT_RANK: Record<Verdict, number> = { fits: 2, tight: 1, no: 0 };

/**
 * The quantization to offer first: among those that can be downloaded and fit
 * on the disk, the best verdict; within it the highest quality in the 4 to 6
 * bit band (Q4_K_M to Q6_K), where answers are close to the full weights at a
 * fraction of the memory; outside the band, the nearest to it. Null when none
 * can be downloaded. Pure.
 */
export function recommendQuant(
    quants: readonly Pick<HfQuant, "quant" | "bits" | "blocked">[],
    estimates: readonly QuantEstimate[]
): string | null {
    const byQuant = new Map(estimates.map((entry) => [entry.quant, entry]));
    const open = quants.filter(
        (quant) => !quant.blocked && byQuant.get(quant.quant)?.diskOk !== false
    );
    if (open.length === 0) return null;
    const distance = (bits: number) =>
        bits < LOWEST_PREFERRED_BITS
            ? LOWEST_PREFERRED_BITS - bits
            : bits > HIGHEST_PREFERRED_BITS
              ? bits - HIGHEST_PREFERRED_BITS
              : 0;
    const ranked = [...open].sort((a, b) => {
        const verdict =
            VERDICT_RANK[byQuant.get(b.quant)?.verdict ?? "no"] -
            VERDICT_RANK[byQuant.get(a.quant)?.verdict ?? "no"];
        if (verdict !== 0) return verdict;
        const shared = byQuant.get(a.quant)?.verdict ?? "no";
        // Nothing fits: the smallest file comes closest.
        if (shared === "no") return a.bits - b.bits;
        const band = distance(a.bits) - distance(b.bits);
        if (band !== 0) return band;
        // A fit takes the best quality; a tight one the most room.
        return shared === "fits" ? b.bits - a.bits : a.bits - b.bits;
    });
    return ranked[0]!.quant;
}
