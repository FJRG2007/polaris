/**
 * How a Polar turn on a model served by a person's own computer is answered
 * (`chat.turn.local.options`): the samplers the call asked for, and for
 * Ollama the context the model is loaded with.
 *
 * The context is the part that costs. Ollama loads a model for exactly one
 * `num_ctx` and loads it again, from disk, for a request naming another, so:
 *
 * - nothing chosen is 8192 (`core.PLANNED_CONTEXT_TOKENS`), never the model's
 *   trained maximum, whose KV cache alone can outgrow the card;
 * - a turn with tools (an agent turn, whose tool list and results fill a
 *   short window at once) asks for up to 32768, as far as the fit estimate
 *   (`fit.ts`) keeps the model where it runs at 8192 - a context that pushes
 *   it off the graphics card is slower than a shorter one - and 8192 when the
 *   computer reports too little to tell;
 * - a model keeps the largest context it was sent (`stableContext`), so a
 *   chat turn after an agent turn does not shrink it and reload it.
 *
 * The cache is this process's memory: a restart, or a second dashboard
 * process, starts from the wanted value again, which costs at most one load.
 *
 * Pure apart from the shared cache.
 */

import * as core from "@polaris/core";
import { estimateLoad, type FitInput } from "./fit";

/** The context a turn without tools asks for. */
export const CHAT_CONTEXT = core.PLANNED_CONTEXT_TOKENS;
/** The most a turn with tools asks for. */
export const AGENT_CONTEXT = 32_768;
/** The steps the agent context is searched in. */
const CONTEXT_STEP = 1024;
/** Models whose context is remembered, newest kept. */
export const CONTEXT_CACHE_MAX = 1000;

/** What the computer reports, as `catalogue.localModelFacts` reads it. */
export interface ComputerFacts {
    readonly hardware: core.LocalHardware | null;
    readonly sizeBytes: number | null;
}

/** Whether a load at `context` stays as well placed as one at the chat context. Pure. */
function keepsPlacement(input: Omit<FitInput, "context">, hardware: core.LocalHardware, context: number, base: core.FitEstimate): boolean {
    const estimate = estimateLoad({ ...input, context }, hardware, "ollama");
    if (estimate.fit === "no") return false;
    if (base.placement === "gpu") return estimate.placement === "gpu";
    if (base.placement === "split") return estimate.placement !== "cpu" && estimate.gpuShare >= base.gpuShare;
    return true;
}

/**
 * The context one turn wants: `CHAT_CONTEXT` without tools; with tools the
 * largest multiple of 1024 up to `AGENT_CONTEXT` that keeps the model as well
 * placed as at `CHAT_CONTEXT`, never less than that. Pure.
 */
export function wantedContext(tools: boolean, facts: ComputerFacts): number {
    if (!tools || !facts.hardware || !facts.sizeBytes) return CHAT_CONTEXT;
    // The cache type is Ollama's default, the one the managed runtime runs with.
    const input = { weightsBytes: facts.sizeBytes, paramsB: null, kvCacheType: "f16" as const };
    const base = estimateLoad({ ...input, context: CHAT_CONTEXT }, facts.hardware, "ollama");
    if (base.fit === "no") return CHAT_CONTEXT;
    if (keepsPlacement(input, facts.hardware, AGENT_CONTEXT, base)) return AGENT_CONTEXT;
    // The placement only gets worse as the context grows, so the largest that keeps it is found by halving.
    let low = CHAT_CONTEXT / CONTEXT_STEP;
    let high = AGENT_CONTEXT / CONTEXT_STEP - 1;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (keepsPlacement(input, facts.hardware, middle * CONTEXT_STEP, base)) low = middle;
        else high = middle - 1;
    }
    return low * CONTEXT_STEP;
}

const SHARED = globalThis as { __polarLocalContexts?: Map<string, number> };

/** The cache of the contexts models were sent, kept across hot reloads. */
export function contextCache(): Map<string, number> {
    SHARED.__polarLocalContexts ??= new Map();
    return SHARED.__polarLocalContexts;
}

/** The key one model on one computer's server is remembered under. Pure. */
export function contextKey(ref: { runnerId: string; server: string; host: string; model: string }): string {
    return `${ref.runnerId}\n${ref.server}\n${ref.host}\n${ref.model}`;
}

/**
 * The context to send: the larger of what the model was last sent and what
 * this turn wants, remembered for the next turn. A model is never sent a
 * smaller context than it holds, so it is loaded again only when a turn needs
 * more.
 */
export function stableContext(key: string, wanted: number, cache: Map<string, number> = contextCache()): number {
    const held = cache.get(key);
    const context = held !== undefined && held >= wanted ? held : wanted;
    cache.delete(key);
    cache.set(key, context);
    while (cache.size > CONTEXT_CACHE_MAX) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
    }
    return context;
}

/** The samplers an AI SDK call asked for, in a turn's names. */
export interface CallSampling {
    readonly temperature?: number;
    readonly topP?: number;
    readonly topK?: number;
    readonly presencePenalty?: number;
    readonly frequencyPenalty?: number;
    readonly maxOutputTokens?: number;
    readonly stopSequences?: readonly string[];
    readonly seed?: number;
}

/**
 * The options of one turn on a computer's model: the call's samplers, each
 * kept only when it is in range, and for Ollama the context
 * (`stableContext` of `wantedContext`).
 */
export function computerTurnOptions(
    ref: { runnerId: string; server: core.LocalModelServer; host: string; model: string },
    call: CallSampling,
    tools: boolean,
    facts: ComputerFacts,
    cache: Map<string, number> = contextCache()
): core.LocalTurnOptions {
    const options = core.readLocalTurnOptions({
        temperature: call.temperature,
        topP: call.topP,
        topK: call.topK,
        presencePenalty: call.presencePenalty,
        frequencyPenalty: call.frequencyPenalty,
        maxTokens: call.maxOutputTokens,
        stop: call.stopSequences ? [...call.stopSequences] : undefined,
        seed: call.seed
    });
    if (ref.server !== "ollama") return options;
    return { ...options, contextLength: stableContext(contextKey(ref), wantedContext(tools, facts), cache) };
}
