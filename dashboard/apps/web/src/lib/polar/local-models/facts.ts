/**
 * What a marketplace card says about an open-weight model before anything is
 * downloaded: its size in parameters, the context it was trained for, the
 * quantizations it is published in with their file sizes, and - for the
 * machine the person picked - whether it fits, the memory and disk it takes
 * and how fast it should answer.
 *
 * Read from the model's own published data only: the Hub's model info (its
 * GGUF summary and safetensors parameter count, https://huggingface.co/docs/hub/api)
 * and, where the repository has no GGUF summary, its `config.json`. Every
 * figure nobody published stays null, with the reason, so the card can say
 * why instead of guessing.
 *
 * Pure: the network half is `hf-service.ts` (`modelFacts`).
 */

import { z } from "zod";
import * as hf from "./hf";
import type { ModelShape } from "./fit";
import type * as core from "@polaris/core";
import type { KvCacheType } from "./params";
import type { FitEngine } from "./fit";
import { engineFor, estimateQuant, recommendQuant, type Verdict } from "./estimate";

/** Why a figure is missing: the repository is gated, or its publisher does not say. */
export type MissingReason = "gated" | "unpublished";

export interface FactsQuant {
    readonly quant: string;
    readonly bits: number;
    readonly sizeBytes: number;
    readonly blocked: hf.HfQuant["blocked"];
}

export interface ModelFacts {
    readonly id: string;
    readonly paramsB: number | null;
    readonly contextLength: number | null;
    /** "gguf": quantized files to pick from; "weights": full-precision weights only, a GGUF build is needed. */
    readonly format: "gguf" | "weights" | "none";
    readonly gated: boolean;
    readonly quants: readonly FactsQuant[];
    /** The vision projector's size, added to what a vision model needs. */
    readonly projectorBytes: number;
    /** Full-precision weights, for a repository without GGUF files. */
    readonly weightsBytes: number;
    readonly shape: ModelShape | null;
    /** Why the parameters or context are null, when they are. */
    readonly missing: {
        readonly params: MissingReason | null;
        readonly context: MissingReason | null;
    };
}

const count = z.number().finite().positive();

const safetensorsSchema = z.object({ total: count.optional() }).passthrough();

/** The fields of a `config.json` that size a model; multimodal ones nest the text model. */
const textConfig = z
    .object({
        max_position_embeddings: count.optional(),
        n_positions: count.optional(),
        max_sequence_length: count.optional(),
        num_hidden_layers: count.optional(),
        num_attention_heads: count.optional(),
        num_key_value_heads: count.optional(),
        hidden_size: count.optional(),
        head_dim: count.optional()
    })
    .passthrough();

export const configSchema = textConfig.extend({ text_config: textConfig.optional() });
export type ModelConfig = z.infer<typeof configSchema>;

/** The context and KV-cache shape a `config.json` gives. Pure. */
export function readConfig(body: unknown): { context: number | null; shape: ModelShape | null } {
    const parsed = configSchema.safeParse(body);
    if (!parsed.success) return { context: null, shape: null };
    const text = parsed.data.text_config ?? parsed.data;
    const raw =
        text.max_position_embeddings ??
        parsed.data.max_position_embeddings ??
        text.n_positions ??
        text.max_sequence_length ??
        null;
    // Some configs carry a sentinel (1e30) for "unbounded": not a trained length.
    const context = raw !== null && raw <= 16_777_216 ? Math.floor(raw) : null;
    const layers = text.num_hidden_layers;
    const heads = text.num_attention_heads;
    const kvHeads = text.num_key_value_heads ?? heads;
    const headDim =
        text.head_dim ?? (text.hidden_size && heads ? text.hidden_size / heads : undefined);
    return {
        context,
        shape: layers && kvHeads && headDim ? { layers, kvHeads, headDim } : null
    };
}

/** Whether a repository's facts need its `config.json` too: no GGUF summary gave the context. Pure. */
export function needsConfig(info: unknown): boolean {
    const repo = hf.readRepo(info, "gguf");
    return repo !== null && repo.contextLength === null && !repo.gated;
}

/** One repository's facts from its model info and, when read, its `config.json`. Null when it is not a model. Pure. */
export function readFacts(info: unknown, config: unknown = null): ModelFacts | null {
    const repo = hf.readRepo(info, "gguf");
    if (!repo) return null;
    const safetensors = safetensorsSchema.safeParse(
        (info as { safetensors?: unknown }).safetensors ?? {}
    );
    const fromSafetensors =
        safetensors.success && safetensors.data.total && safetensors.data.total > 1e6
            ? Math.round((safetensors.data.total / 1e9) * 100) / 100
            : null;
    const read = readConfig(config);
    // The publisher's own count first (GGUF summary, then safetensors), the name last.
    const published = hf.paramsOf((info as { gguf?: unknown }).gguf ?? null, "");
    const paramsB = published ?? fromSafetensors ?? repo.paramsB;
    const contextLength = repo.contextLength ?? read.context;
    const reason = (value: number | null): MissingReason | null =>
        value !== null ? null : repo.gated ? "gated" : "unpublished";
    const weights = repo.quants.length === 0 ? repo.totalBytes : 0;
    return {
        id: repo.id,
        paramsB,
        contextLength,
        format: repo.quants.length > 0 ? "gguf" : weights > 0 ? "weights" : "none",
        gated: repo.gated,
        quants: repo.quants.map(({ quant, bits, sizeBytes, blocked }) => ({
            quant,
            bits,
            sizeBytes,
            blocked
        })),
        projectorBytes: repo.projector?.sizeBytes ?? 0,
        weightsBytes: weights,
        shape: read.shape,
        missing: { params: reason(paramsB), context: reason(contextLength) }
    };
}

/** The context the cards and the machine's orders estimate at. */
export const PLANNED_CONTEXT = 8192;

/** The quantization a GGUF build of a full-precision model is rated at when none is published. */
export const BUILD_QUANT = "Q4_K_M";

/** One model on one machine, as the card shows it. */
export interface TargetFit {
    readonly quant: string;
    /** The quantization is not published here: the figures are for a 4-bit build of it. */
    readonly build: boolean;
    readonly verdict: Verdict;
    readonly tokensPerSecond: number;
    /** Where the weights sit: all on the card(s), split with the processor, or the processor only. */
    readonly placement?: core.FitEstimate["placement"];
    /** False when it does not fit in memory at all. */
    readonly memoryFits?: boolean;
    readonly memoryBytes: number;
    readonly diskNeededBytes: number;
    readonly diskOk: boolean;
    readonly maxContext: number;
    /** The runtime it answers fastest on there: the one handed more of the machine's cards. */
    readonly engine: FitEngine;
    /** Every published file is one Polaris cannot download. */
    readonly unloadable?: true;
    /** The publisher asks for a sign-in before the files can be downloaded. */
    readonly gated?: true;
}

/**
 * The model on one machine at `context` tokens: the recommended published
 * quantization, or - for a repository of full-precision weights - a 4-bit
 * build of it sized from its parameter count. Null when nothing sizes it. Pure.
 */
export function fitOn(
    facts: ModelFacts,
    hardware: core.LocalHardware,
    context: number,
    kvCacheType: KvCacheType = "f16"
): TargetFit | null {
    const repo = {
        paramsB: facts.paramsB,
        contextLength: facts.contextLength,
        projector:
            facts.projectorBytes > 0
                ? { path: "mmproj", sizeBytes: facts.projectorBytes, sha256: null }
                : null
    };
    if (facts.quants.length > 0) {
        const estimates = facts.quants.map((quant) =>
            estimateQuant(repo, quant, hardware, context, kvCacheType)
        );
        const chosen = recommendQuant(facts.quants, estimates) ?? facts.quants[0]!.quant;
        const estimate = estimates.find((entry) => entry.quant === chosen)!;
        return {
            ...pick(estimate),
            ...(facts.quants.every((quant) => quant.blocked) ? { unloadable: true as const } : {}),
            ...(facts.gated ? { gated: true as const } : {}),
            build: false,
            engine: engineFor(hardware)
        };
    }
    if (!facts.paramsB) return null;
    const sizeBytes = Math.round((facts.paramsB * 1e9 * hf.quantBits(BUILD_QUANT)) / 8);
    const estimate = estimateQuant(
        repo,
        { quant: BUILD_QUANT, sizeBytes, blocked: null },
        hardware,
        context,
        kvCacheType
    );
    return {
        ...pick(estimate),
        ...(facts.gated ? { gated: true as const } : {}),
        build: true,
        engine: engineFor(hardware)
    };
}

function pick(
    estimate: ReturnType<typeof estimateQuant>
): Omit<TargetFit, "build" | "engine" | "unloadable" | "gated"> {
    return {
        quant: estimate.quant,
        verdict: estimate.verdict,
        tokensPerSecond: estimate.tokensPerSecond,
        placement: estimate.placement,
        memoryFits: estimate.memoryFits,
        memoryBytes: estimate.memoryBytes,
        diskNeededBytes: estimate.diskNeededBytes,
        diskOk: estimate.diskOk,
        maxContext: estimate.maxContext
    };
}

/** The ids a facts request may name at once: one page of cards. */
export const FACTS_MAX_IDS = 30;

/** `?facts=a/b,c/d`: the repository ids, deduplicated, invalid ones dropped, at most one page. Pure. */
export function factsIds(raw: string | null): string[] {
    if (!raw) return [];
    const ids = raw
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => hf.isRepoId(entry));
    return [...new Set(ids)].slice(0, FACTS_MAX_IDS);
}
