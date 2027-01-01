/**
 * How the native engine speaks to Polaris's compatible API, per model.
 *
 * Two wires: the Anthropic Messages one (`/v1/messages`) for Claude models,
 * where `cache_control` breakpoints and signed thinking reach Anthropic as
 * they are (`compat/anthropic-request.ts`), and the OpenAI-compatible one
 * (`/v1/chat/completions`) for every other model, whose providers cache a
 * repeated prefix on their own (OpenAI, DeepSeek, Gemini's implicit cache).
 *
 * On the Anthropic wire two breakpoints are set, as Claude Code sets them:
 * one on the system prompt, which caches the tools and the system prompt
 * (they come first in Anthropic's prefix order), and one on the newest
 * message, so each step of a turn reads everything before it from the cache
 * and only pays for what is new.
 *
 * The effort level travels as each wire's own parameter: `output_config.effort`
 * (the Anthropic provider's `effort` option) and `reasoning_effort` (the
 * OpenAI-compatible provider's `reasoningEffort`), which the router maps to
 * the routed provider's parameter (`lib/polar/effort.ts`).
 *
 * Pure and server-free.
 */

import type { ModelMessage, SystemModelMessage } from "ai";

export type ModelWire = "anthropic" | "openai-compatible";

/** Claude Code's effort levels (`/effort`). */
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

/** The provider name the OpenAI-compatible model is created with (`launch.ts`),
 *  which keys its provider options. */
export const COMPAT_PROVIDER = "polaris";

/** The wire a model id is spoken to on: Anthropic's for Claude models. Pure. */
export function wireFor(model: string): ModelWire {
    return /(^|[/:._-])(claude|anthropic)([/:._-]|$)/i.test(model) || /^claude-/i.test(model) ? "anthropic" : "openai-compatible";
}

/** An effort level a person typed, or null. Pure. */
export function readEffort(raw: string | null | undefined): EffortLevel | null {
    const value = raw?.trim().toLowerCase();
    return value && (EFFORT_LEVELS as readonly string[]).includes(value) ? (value as EffortLevel) : null;
}

/** The provider options of one call, or null for none. Pure. */
export function callOptions(wire: ModelWire, effort: EffortLevel | null): Record<string, Record<string, unknown>> | null {
    if (!effort) return null;
    if (wire === "anthropic") return { anthropic: { effort } };
    // The OpenAI wire has no "max"; its highest is xhigh.
    return { [COMPAT_PROVIDER]: { reasoningEffort: effort === "max" ? "xhigh" : effort } };
}

const EPHEMERAL = { anthropic: { cacheControl: { type: "ephemeral" } } } as const;

/**
 * The system prompt and the conversation with cache breakpoints on the
 * system prompt and the newest message. Never changes `messages`. Pure.
 */
export function cacheMarked(system: string, messages: readonly ModelMessage[]): { system: SystemModelMessage; messages: ModelMessage[] } {
    const last = messages.length - 1;
    return {
        system: { role: "system", content: system, providerOptions: EPHEMERAL as never },
        messages: messages.map((message, index) =>
            index === last ? ({ ...message, providerOptions: { ...(message.providerOptions ?? {}), ...EPHEMERAL } } as ModelMessage) : message
        )
    };
}

/**
 * The conversation without the reasoning of answers before `turnStart`, the
 * index where the prompt being answered starts: a provider that does not
 * take reasoning back refuses the whole call for it, and Anthropic ignores
 * thinking from earlier turns. The turn in progress keeps its own, which
 * Anthropic's signed thinking needs between tool calls. Never changes
 * `messages`. Pure.
 */
export function withoutEarlierReasoning(messages: readonly ModelMessage[], turnStart: number): ModelMessage[] {
    return messages.flatMap((message, index) => {
        if (index >= turnStart || message.role !== "assistant" || typeof message.content === "string") return [message];
        if (!message.content.some((part) => part.type === "reasoning")) return [message];
        const kept = message.content.filter((part) => part.type !== "reasoning");
        // An answer that was only thinking says nothing once it is gone.
        return kept.length ? [{ ...message, content: kept }] : [];
    });
}

/**
 * The context window of a model id, in tokens, where its family publishes
 * one that holds for every current model of it; null when unknown, and the
 * engine falls back to the conversation's size in characters. Pure.
 */
export function contextWindowFor(model: string): number | null {
    const id = model.toLowerCase();
    if (/\[1m\]|-1m\b/.test(id)) return 1_000_000;
    if (/claude/.test(id)) return 200_000;
    if (/gemini-(2\.5|3)/.test(id)) return 1_000_000;
    if (/gpt-5|gpt-4\.1/.test(id)) return 400_000;
    if (/deepseek/.test(id)) return 128_000;
    return null;
}

/** How providers say a request is too long for the model. */
const TOO_LONG = [
    // Anthropic, and what Polaris's own API answers (`compat/errors.ts`).
    // Z.AI's 1261 says it without the verb.
    /prompt (is )?too long/,
    // Alibaba Model Studio.
    /range of input length/,
    // OpenAI, OpenRouter, vLLM, Mistral, DeepSeek.
    /context[ _](length|window)|maximum context|context_length_exceeded/,
    // Bedrock.
    /input is too long/,
    // Gemini.
    /input token count.*exceeds the maximum/,
    // xAI.
    /maximum prompt length/,
    // Groq.
    /reduce the length of the messages/,
    // GitHub Copilot.
    /prompt token count.*exceeds the limit/,
    // llama.cpp, LM Studio, Ollama.
    /exceeds the available context|greater than the context/,
    /too many tokens/
];

/** A limit on tokens over time, which some providers also word as too many
 *  tokens (Bedrock's throttling): waiting fixes it, a shorter request does not. */
const THROTTLED = /rate limit|too many requests|throttl|please wait|per (minute|hour|day)/;

/** Whether a provider's refusal says the request was too long for the model. */
export function isContextOverflow(error: unknown): boolean {
    const text = `${(error as { message?: string })?.message ?? ""} ${JSON.stringify((error as { responseBody?: unknown })?.responseBody ?? "")}`.toLowerCase();
    return !THROTTLED.test(text) && TOO_LONG.some((said) => said.test(text));
}
