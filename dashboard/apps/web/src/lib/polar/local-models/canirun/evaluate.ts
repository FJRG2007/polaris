/**
 * "Can it run?" for one machine, ported from CanIRun.ai so a verdict here reads
 * the same as on their site: the same fit tiers (runs, tight, falls back to
 * system RAM, does not fit), the same tokens-per-second roofline, the same
 * memory percentage, score, grade letter and grade color.
 *
 * CanIRun.ai is by Miguel Angel Duran (midudev), MIT licensed:
 * https://github.com/midudev/canirun.ai - `packages/compatibility/src/index.ts`
 * (`evaluateModel`, `estimateTokensPerSecond`, `memoryPercentage`,
 * `computeScore`, `scoreToGrade`, `evaluateModelComplete`, `GRADES`,
 * `matchGPU`, `matchApple`) and `src/lib/compatibility-api.ts`
 * (`resolveHardware`, the server-side reading of a described machine). The
 * GPU and Apple chip tables (`devices.json`) and the model list
 * (`models.json`, refreshed by `scripts/refresh-canirun-models.mjs`) are
 * theirs too.
 *
 * What differs: their browser guesses the machine; here the machine reports
 * itself (`core.LocalHardware`: RAM, each card with its own memory, unified or
 * not), and only the cards the chosen runtime can use are counted. Pure.
 */

import devices from "./devices.json";
import * as core from "@polaris/core";
import catalogue from "./models.json";

const GIB = 1024 ** 3;

/** The machine as their engine reads it (`HardwareInfo`, the fields it uses). */
export interface CanIRunHardware {
    readonly deviceName: string | null;
    readonly isAppleSilicon: boolean;
    readonly isUnifiedMemory: boolean;
    readonly gpuCount: number;
    /** Per card, GB. Null when the model runs out of shared or system RAM. */
    readonly estimatedVRAM: number | null;
    /** Per card, GB/s. */
    readonly memoryBandwidth: number | null;
    readonly systemRAM: number | null;
    readonly totalUsableRAM: number | null;
}

export type ModelStatus = "can-run" | "tight" | "can-run-slow" | "cannot-run" | "unknown";
export type Grade = "S" | "A" | "B" | "C" | "D" | "F" | "?";

/** Their grade colors, as their site draws them. */
export const GRADE_COLORS: Record<Grade, string> = {
    S: "#22c55e",
    A: "#4ade80",
    B: "#a3e635",
    C: "#f59e0b",
    D: "#f97316",
    F: "#ef4444",
    "?": "#56565f"
};

export const GRADES: readonly Grade[] = ["S", "A", "B", "C", "D", "F", "?"];

export interface Quantization {
    readonly name: string;
    readonly bits: number;
    readonly vramGB: number;
    readonly diskGB: number;
    readonly quality: string;
}

export interface CanIRunModel {
    readonly id: string;
    readonly name: string;
    readonly provider: string;
    readonly params: string;
    readonly paramsBillions: number;
    readonly activeParams: string | null;
    readonly architecture: "dense" | "moe";
    readonly releaseDate: string | null;
    readonly contextLength: number;
    readonly useCase: readonly string[];
    readonly url: string | null;
    readonly license: string | null;
    readonly ollamaId: string | null;
    readonly quants: readonly Quantization[];
}

export interface ModelEvaluation {
    readonly status: ModelStatus;
    readonly toksPerSec: number | null;
    readonly memPct: number | null;
    readonly score: number;
    readonly grade: Grade;
}

const DEVICES = devices as unknown as { gpus: Record<string, [number, number]>; apple: Record<string, [number, number]> };

/** Their model list, as last refreshed. */
export function canIRunModels(): readonly CanIRunModel[] {
    return (catalogue as { models: CanIRunModel[] }).models;
}

export function canIRunFetchedAt(): string {
    return (catalogue as { fetchedAt: string }).fetchedAt;
}

// ---- their device tables -----------------------------------------------------------------

/** `matchGPU`: the longest table name the card's name contains. */
export function matchGPU(renderer: string): { vram: number; bw: number } | null {
    const upper = renderer.toUpperCase().replace(/\(TM\)/g, "").replace(/\s+/g, " ").trim();
    let best: { vram: number; bw: number } | null = null;
    let bestLength = 0;
    for (const [name, [vram, bw]] of Object.entries(DEVICES.gpus)) {
        if (upper.includes(name.toUpperCase()) && name.length > bestLength) {
            best = { vram, bw };
            bestLength = name.length;
        }
    }
    return best;
}

/** `matchApple`: the first chip the name contains, M1 for any other Apple name. */
export function matchApple(renderer: string): { ram: number; bw: number } | null {
    const lower = renderer.toLowerCase();
    for (const [chip, [ram, bw]] of Object.entries(DEVICES.apple)) if (lower.includes(chip)) return { ram, bw };
    if (lower.includes("apple")) return DEVICES.apple.m1 ? { ram: DEVICES.apple.m1[0], bw: DEVICES.apple.m1[1] } : null;
    return null;
}

// ---- the machine -------------------------------------------------------------------------

/**
 * `resolveHardware`, fed with what the machine reported instead of what a
 * caller typed: an Apple chip is one unified pool; identical discrete cards
 * add up (their `gpuCount`); a card the processor carries, or none, means the
 * model runs from system RAM at the table's bandwidth for that chip, else
 * their dual-channel DDR5 50 GB/s. Pure.
 */
export function canIRunHardware(hardware: core.LocalHardware): CanIRunHardware {
    const ramGb = hardware.ramBytes > 0 ? hardware.ramBytes / GIB : null;
    const apple = hardware.gpus.find((gpu) => gpu.vendor === "apple");
    if (apple) {
        const chip = matchApple(apple.name);
        const total = ramGb ?? chip?.ram ?? null;
        return { deviceName: apple.name, isAppleSilicon: true, isUnifiedMemory: false, gpuCount: 1, estimatedVRAM: null, memoryBandwidth: chip?.bw ?? null, systemRAM: null, totalUsableRAM: total };
    }
    const discrete = hardware.gpus.filter((gpu) => !gpu.unified && gpu.vramBytes > 0);
    if (discrete.length) {
        // Only identical cards are combined, as on their site: the largest group of one model.
        const groups = new Map<string, typeof discrete>();
        for (const gpu of discrete) groups.set(gpu.name, [...(groups.get(gpu.name) ?? []), gpu]);
        const group = [...groups.values()].sort((a, b) => b.length - a.length || b[0]!.vramBytes - a[0]!.vramBytes)[0]!;
        const card = group[0]!;
        const match = matchGPU(card.name);
        return {
            deviceName: card.name,
            isAppleSilicon: false,
            isUnifiedMemory: false,
            gpuCount: Math.min(8, group.length),
            estimatedVRAM: card.vramBytes / GIB,
            memoryBandwidth: match?.bw || null,
            systemRAM: ramGb ?? 16,
            totalUsableRAM: card.vramBytes / GIB
        };
    }
    const integrated = hardware.gpus[0] ?? null;
    const bandwidth = (integrated && matchGPU(integrated.name)?.bw) || 50;
    return { deviceName: integrated?.name ?? null, isAppleSilicon: false, isUnifiedMemory: false, gpuCount: 1, estimatedVRAM: null, memoryBandwidth: bandwidth, systemRAM: ramGb, totalUsableRAM: ramGb };
}

// ---- their engine ------------------------------------------------------------------------

function dedicatedVramGB(hw: CanIRunHardware): number | null {
    if (hw.estimatedVRAM == null || hw.estimatedVRAM <= 0) return hw.estimatedVRAM;
    return hw.estimatedVRAM * hw.gpuCount;
}

function scaledBandwidth(hw: CanIRunHardware): number | null {
    return hw.memoryBandwidth == null ? null : hw.memoryBandwidth * hw.gpuCount;
}

/** `evaluateModel`. */
export function evaluateModel(vramNeeded: number, hw: CanIRunHardware): ModelStatus {
    if ((hw.isAppleSilicon || hw.isUnifiedMemory) && hw.totalUsableRAM) {
        const usable = hw.totalUsableRAM * 0.75;
        if (vramNeeded <= usable * 0.7) return "can-run";
        if (vramNeeded <= usable) return "tight";
        return "cannot-run";
    }
    const vram = dedicatedVramGB(hw);
    if (vram) {
        if (vramNeeded <= vram * 0.85) return "can-run";
        if (vramNeeded <= vram * 1.1) return "tight";
        if (hw.systemRAM && hw.systemRAM > vram && vramNeeded <= vram + hw.systemRAM * 0.7) return "can-run-slow";
        return "cannot-run";
    }
    if (hw.totalUsableRAM) {
        const usable = hw.totalUsableRAM * 0.7;
        if (vramNeeded <= usable * 0.7) return "can-run";
        if (vramNeeded <= usable) return "tight";
        return "cannot-run";
    }
    return "unknown";
}

/** DDR5 dual-channel, their figure for system RAM. */
const SYSTEM_RAM_BW_GBS = 50;

/** `estimateTokensPerSecond`: bandwidth over the bytes read per token. */
export function estimateTokensPerSecond(workingSetGB: number, hw: CanIRunHardware, residentGB = workingSetGB): number | null {
    const bandwidth = scaledBandwidth(hw);
    if (!bandwidth) return null;
    const efficiency = hw.isAppleSilicon || hw.isUnifiedMemory ? 0.65 : 0.7;
    const resident = Math.max(workingSetGB, residentGB);
    const vram = dedicatedVramGB(hw);
    if (vram && resident > vram && hw.systemRAM) {
        const fractionVram = Math.min(1, vram / resident);
        // Harmonic mean: the slower path sets the pace; 0.85 for the PCIe transfers.
        const effective = 1 / (fractionVram / bandwidth + (1 - fractionVram) / SYSTEM_RAM_BW_GBS);
        return Math.max(1, Math.round((effective / workingSetGB) * efficiency * 0.85));
    }
    return Math.round((bandwidth / workingSetGB) * efficiency);
}

/** `memoryPercentage`: over 100 when it spills to system RAM. */
export function memoryPercentage(vramNeeded: number, hw: CanIRunHardware): number | null {
    if (hw.isAppleSilicon || hw.isUnifiedMemory) return hw.totalUsableRAM ? Math.round((vramNeeded / hw.totalUsableRAM) * 100) : null;
    const vram = dedicatedVramGB(hw) || hw.totalUsableRAM;
    return vram ? Math.round((vramNeeded / vram) * 100) : null;
}

const lerp = (x: number, x0: number, x1: number, y0: number, y1: number): number => y0 + (y1 - y0) * ((x - x0) / (x1 - x0));

/** `computeScore`: speed 55%, memory headroom 35%, a bonus for size, cut for a tight or spilled fit. */
export function computeScore(status: ModelStatus, toksPerSec: number | null, paramsBillions: number, memPct: number | null): number {
    if (status === "cannot-run" || status === "unknown") return 0;
    let speed: number;
    if (toksPerSec === null) speed = status === "can-run" ? 45 : 20;
    else if (toksPerSec >= 80) speed = 100;
    else if (toksPerSec >= 40) speed = lerp(toksPerSec, 40, 80, 80, 100);
    else if (toksPerSec >= 20) speed = lerp(toksPerSec, 20, 40, 55, 80);
    else if (toksPerSec >= 10) speed = lerp(toksPerSec, 10, 20, 35, 55);
    else if (toksPerSec >= 5) speed = lerp(toksPerSec, 5, 10, 15, 35);
    else speed = lerp(Math.max(toksPerSec, 0), 0, 5, 0, 15);
    let headroom = 45;
    if (memPct !== null) {
        if (memPct <= 20) headroom = 100;
        else if (memPct <= 40) headroom = lerp(memPct, 20, 40, 100, 75);
        else if (memPct <= 60) headroom = lerp(memPct, 40, 60, 75, 45);
        else if (memPct <= 80) headroom = lerp(memPct, 60, 80, 45, 20);
        else headroom = lerp(Math.min(memPct, 100), 80, 100, 20, 0);
    }
    const quality = Math.min(12, Math.log2(paramsBillions + 1) * 2);
    const fit = status === "can-run-slow" ? 0.6 : status === "tight" ? 0.75 : 1;
    return Math.round((speed * 0.55 + headroom * 0.35 + quality) * fit);
}

/** `scoreToGrade`. */
export function scoreToGrade(score: number, status: ModelStatus): Grade {
    if (status === "cannot-run") return "F";
    if (status === "unknown") return "?";
    if (status === "can-run-slow") return score >= 40 ? "C" : "D";
    if (status === "tight" && score < 20) return "D";
    if (score >= 85) return "S";
    if (score >= 70) return "A";
    if (score >= 55) return "B";
    if (score >= 40) return "C";
    if (score >= 20) return "D";
    return "F";
}

/** `getActiveParamsBillions`: an MoE model's active share, read from "3.3B active". */
export function activeParamsBillions(model: Pick<CanIRunModel, "paramsBillions" | "architecture" | "activeParams">): number {
    if (model.architecture !== "moe") return model.paramsBillions;
    const parsed = Number.parseFloat(model.activeParams?.match(/([\d.]+)\s*B/i)?.[1] ?? "");
    return Number.isFinite(parsed) && parsed > 0 ? parsed : model.paramsBillions;
}

/** Image and video generators: their `diffusion` memory profile, which has no tokens per second. */
export function isDiffusion(model: Pick<CanIRunModel, "useCase">): boolean {
    return model.useCase.includes("image") || model.useCase.includes("video");
}

/** `evaluateModelComplete`. */
export function evaluate(vramGB: number, hw: CanIRunHardware, paramsBillions: number, options: { activeParamsBillions?: number; diffusion?: boolean } = {}): ModelEvaluation {
    const active = options.activeParamsBillions && options.activeParamsBillions > 0 ? Math.min(options.activeParamsBillions, paramsBillions) : paramsBillions;
    const workingSet = paramsBillions > 0 && active < paramsBillions ? Math.max(0.5, vramGB * (active / paramsBillions)) : vramGB;
    const status = evaluateModel(vramGB, hw);
    const toksPerSec = options.diffusion ? null : estimateTokensPerSecond(workingSet, hw, vramGB);
    const memPct = memoryPercentage(vramGB, hw);
    const score = computeScore(status, toksPerSec, paramsBillions, memPct);
    return { status, toksPerSec, memPct, score, grade: scoreToGrade(score, status) };
}

/** One of their models at one quantization. */
export function evaluateQuant(model: CanIRunModel, quant: Quantization, hw: CanIRunHardware): ModelEvaluation {
    return evaluate(quant.vramGB, hw, model.paramsBillions, { activeParamsBillions: activeParamsBillions(model), diffusion: isDiffusion(model) });
}

/** The memory a GGUF file of `fileBytes` needs loaded, as their `makeQuants` sizes one: weights x1.1 + 0.5 GB. */
export function vramForFile(fileBytes: number): number {
    return Math.round(Math.max((fileBytes / GIB / 1.05) * 1.1 + 0.5, 0.5) * 10) / 10;
}
