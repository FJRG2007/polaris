/**
 * Every model of the CanIRun.ai list graded for one machine, at every size it
 * comes in, with the runtime that would run it there and the one that would
 * run it fastest. What the screen's "Can it run?" list draws. Pure.
 */

import * as core from "@polaris/core";
import * as canirun from "./evaluate";
import * as runtimes from "./runtimes";
import { engineHardware, type FitEngine } from "../fit";

export interface QuantVerdict extends canirun.ModelEvaluation {
    readonly name: string;
    readonly bits: number;
    readonly vramGB: number;
    readonly diskGB: number;
    readonly quality: string;
}

export interface ModelVerdict {
    readonly id: string;
    readonly name: string;
    readonly provider: string;
    readonly params: string;
    readonly activeParams: string | null;
    readonly useCase: readonly string[];
    readonly contextLength: number;
    readonly releaseDate: string | null;
    readonly license: string | null;
    readonly url: string | null;
    /** Ollama's name for it: what Install pulls (Ollama's default build of it). */
    readonly ollamaId: string | null;
    readonly runtime: runtimes.RuntimeChoice;
    /** The best of its sizes on this machine, for sorting and the row's own badge. */
    readonly best: QuantVerdict;
    readonly quants: readonly QuantVerdict[];
}

export interface MachineVerdicts {
    /** The machine as graded: its name, memory and bandwidth, null until it reported them. */
    readonly hardware: canirun.CanIRunHardware | null;
    readonly hardwareClass: runtimes.HardwareClass;
    readonly fetchedAt: string;
    readonly models: readonly ModelVerdict[];
}

/** The order of their grades, best first. */
const RANK: Record<canirun.Grade, number> = { S: 0, A: 1, B: 2, C: 3, D: 4, F: 5, "?": 6 };

/**
 * Grade every model on `hardware` for a machine that has `installed`
 * runtimes. A model is graded on the cards the runtime that runs it here can
 * use (Ollama's container gets NVIDIA's only); one nothing here runs is graded
 * on the whole machine, as the faster runtime would use it.
 */
export function machineVerdicts(
    hardware: core.LocalHardware | null,
    installed: readonly FitEngine[],
    /** The machine's NVIDIA cards can run vLLM and SGLang; absent where neither is installed. */
    servingEligible = false
): MachineVerdicts {
    const hardwareClass = runtimes.hardwareClass(hardware);
    const views = new Map<string, canirun.CanIRunHardware | null>();
    const viewFor = (engine: FitEngine | null): canirun.CanIRunHardware | null => {
        const key = engine ?? "all";
        if (!views.has(key)) views.set(key, hardware ? canirun.canIRunHardware(engine ? engineHardware(hardware, engine) : hardware) : null);
        return views.get(key) ?? null;
    };
    const models = canirun.canIRunModels().map((model): ModelVerdict => {
        // Whole on the NVIDIA cards, at one of its sizes: what vLLM and SGLang need.
        const cards = servingEligible ? viewFor("vllm") : null;
        const fitsWhole = cards !== null && model.quants.some((quant) => canirun.evaluateQuant(model, quant, cards).status === "can-run");
        const serving = servingEligible ? { eligible: true, fitsWhole, agentic: runtimes.isAgentic(model.useCase) } : null;
        const runtime = runtimes.chooseRuntime(runtimes.modelKind(model.useCase), hardwareClass, installed, serving);
        const view = viewFor(runtime.here);
        const quants = model.quants.map((quant): QuantVerdict => ({
            name: quant.name,
            bits: quant.bits,
            vramGB: quant.vramGB,
            diskGB: quant.diskGB,
            quality: quant.quality,
            ...(view ? canirun.evaluateQuant(model, quant, view) : { status: "unknown", toksPerSec: null, memPct: null, score: 0, grade: "?" })
        }));
        const best = [...quants].sort((a, b) => RANK[a.grade] - RANK[b.grade] || b.score - a.score || b.bits - a.bits)[0]!;
        return {
            id: model.id,
            name: model.name,
            provider: model.provider,
            params: model.params,
            activeParams: model.activeParams,
            useCase: model.useCase,
            contextLength: model.contextLength,
            releaseDate: model.releaseDate,
            license: model.license,
            url: model.url,
            ollamaId: model.ollamaId,
            runtime,
            best,
            quants
        };
    });
    models.sort((a, b) => RANK[a.best.grade] - RANK[b.best.grade] || b.best.score - a.best.score);
    return { hardware: viewFor(null), hardwareClass, fetchedAt: canirun.canIRunFetchedAt(), models };
}
