/**
 * Embeddings through the gateway, in families.
 *
 * A vector is only comparable with vectors from the same model, so failover
 * never leaves a family: a family is one model (one vector space, one
 * dimension count) and its members are the providers that serve that very
 * model. When the first member's keys are refused the next member is asked,
 * and when every member is refused the call fails - it never quietly answers
 * from another model whose vectors would sit in someone's index next to these
 * and mean nothing.
 *
 * Members and model ids are each provider's own documented ids
 * (platform.openai.com/docs/guides/embeddings, ai.google.dev/gemini-api/docs/embeddings,
 * docs.mistral.ai/capabilities/embeddings, openrouter.ai/docs/api-reference/embeddings,
 * the Qwen3 and BGE model cards on SiliconFlow and Nebius). Every call has the
 * SDK's retries off: the walk here is the retry, and each retry is billed.
 *
 * Server-only apart from the pure helpers.
 */

import { UNRESTRICTED, allowsModel } from "@/lib/polar/company/rules";
import { companyLimitReached } from "@/lib/polar/company/limits";
import { ruleStopOf } from "@/lib/polar/rules/errors";
import { guardTexts } from "@/lib/polar/rules/guard";
import { embedMany, type EmbeddingModel } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { createGoogle } from "@ai-sdk/google";
import { createMistral } from "@ai-sdk/mistral";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { ChatCredential } from "@/lib/agents/model-keys";
import { polarCredentialsFor, polarKeySources, type PolarAccess } from "@/lib/polar/access";
import { PROVIDER_ENDPOINTS } from "@/lib/polar/provider-endpoints";
import { classifyProviderFailure } from "@/lib/polar/provider-failure";
import { polarLimitReached } from "@/lib/polar/usage";

export interface EmbeddingMember {
    provider: string;
    model: string;
}

export interface EmbeddingFamily {
    /** The id a client sends, and the one it is answered with. */
    id: string;
    /** The vector length the model writes when no `dimensions` is asked. */
    dimensions: number;
    /** Whether the model can be asked for shorter vectors (`dimensions`). */
    shortens: boolean;
    /** In the order they are asked. */
    members: readonly EmbeddingMember[];
}

// i18n-ignore: model ids, never translated.
export const EMBEDDING_FAMILIES: readonly EmbeddingFamily[] = [
    {
        id: "text-embedding-3-small",
        dimensions: 1536,
        shortens: true,
        members: [
            { provider: "openai", model: "text-embedding-3-small" },
            { provider: "openrouter", model: "openai/text-embedding-3-small" }
        ]
    },
    {
        id: "text-embedding-3-large",
        dimensions: 3072,
        shortens: true,
        members: [
            { provider: "openai", model: "text-embedding-3-large" },
            { provider: "openrouter", model: "openai/text-embedding-3-large" }
        ]
    },
    {
        id: "text-embedding-ada-002",
        dimensions: 1536,
        shortens: false,
        members: [
            { provider: "openai", model: "text-embedding-ada-002" },
            { provider: "openrouter", model: "openai/text-embedding-ada-002" }
        ]
    },
    {
        id: "gemini-embedding-001",
        dimensions: 3072,
        shortens: true,
        members: [
            { provider: "google-ai", model: "gemini-embedding-001" },
            { provider: "openrouter", model: "google/gemini-embedding-001" }
        ]
    },
    {
        id: "mistral-embed",
        dimensions: 1024,
        shortens: false,
        members: [
            { provider: "mistral", model: "mistral-embed" },
            { provider: "openrouter", model: "mistralai/mistral-embed-2312" }
        ]
    },
    {
        id: "codestral-embed",
        dimensions: 1536,
        shortens: true,
        members: [{ provider: "mistral", model: "codestral-embed" }]
    },
    {
        id: "qwen3-embedding-8b",
        dimensions: 4096,
        shortens: true,
        members: [
            { provider: "openrouter", model: "qwen/qwen3-embedding-8b" },
            { provider: "siliconflow", model: "Qwen/Qwen3-Embedding-8B" },
            { provider: "nebius", model: "Qwen/Qwen3-Embedding-8B" }
        ]
    },
    {
        id: "bge-m3",
        dimensions: 1024,
        shortens: false,
        members: [
            { provider: "siliconflow", model: "BAAI/bge-m3" },
            { provider: "nebius", model: "BAAI/bge-m3" }
        ]
    }
];

/** The ids that mean "whichever family this person can use first". */
export const DEFAULT_EMBEDDING_IDS: ReadonlySet<string> = new Set([
    "default",
    "polar-embed",
    "auto"
]);

/** The family an id names: a family id, or one of its members as
 *  `provider/model`. An id with a trailing `:latest` (an Ollama client's
 *  habit) reads without it. Null for anything else. Pure. */
export function embeddingFamilyOf(id: string): EmbeddingFamily | null {
    const bare = id.trim().replace(/:latest$/, "");
    for (const family of EMBEDDING_FAMILIES) {
        if (family.id === bare) return family;
        if (family.members.some((member) => `${member.provider}/${member.model}` === bare))
            return family;
    }
    return null;
}

/** The families this person holds a key for at least one member of. Pure. */
export function usableFamilies(held: { has(slug: string): boolean }): EmbeddingFamily[] {
    return EMBEDDING_FAMILIES.filter((family) =>
        family.members.some((member) => held.has(member.provider))
    );
}

/** The members to ask, the one a `provider/model` id named first. Pure. */
export function memberOrder(family: EmbeddingFamily, asked: string): EmbeddingMember[] {
    const bare = asked.trim().replace(/:latest$/, "");
    const named = family.members.find((member) => `${member.provider}/${member.model}` === bare);
    return named
        ? [named, ...family.members.filter((member) => member !== named)]
        : [...family.members];
}

/** OpenRouter's base, as `models.ts` calls it. */
const OPENROUTER_BASE = "https://openrouter.ai/api/v1";

/** The AI SDK embedding model for a member on one key, or null when Polar
 *  has no way to ask that provider for embeddings. */
export function embeddingModelFor(
    member: EmbeddingMember,
    credential: ChatCredential
): EmbeddingModel | null {
    const apiKey = credential.secret;
    switch (member.provider) {
        case "openai":
            return createOpenAI({ apiKey }).embedding(member.model);
        case "google-ai":
            return createGoogle({ apiKey }).embeddingModel(member.model);
        case "mistral":
            return createMistral({ apiKey }).embedding(member.model);
        case "openrouter":
            return createOpenAICompatible({
                name: "openrouter",
                baseURL: OPENROUTER_BASE,
                apiKey
            }).embeddingModel(member.model);
        default: {
            const endpoint = PROVIDER_ENDPOINTS[member.provider];
            if (endpoint?.api !== "openai") return null;
            return createOpenAICompatible({
                name: member.provider,
                baseURL: endpoint.baseUrl,
                apiKey
            }).embeddingModel(member.model);
        }
    }
}

/** The kinds of refusal that move on to the next key or member; any other
 *  (a request the provider rejected) would be rejected by every member too. */
const MOVES_ON = new Set(["key", "credit", "paid", "rate", "busy", "down", "model"]);

export interface EmbeddingAnswer {
    family: EmbeddingFamily;
    member: EmbeddingMember;
    credential: ChatCredential;
    embeddings: number[][];
    tokens: number;
    /** Keys and members that refused before this one. */
    fallbacks?: number;
}

export type EmbeddingRefusal =
    | { kind: "unknown_model" }
    | { kind: "no_key" }
    | { kind: "limit" }
    | { kind: "failed"; error: unknown };

/** Where the walk gets its keys, so a test can hand it some. */
export interface EmbeddingDeps {
    sources: (userId: string, access: PolarAccess) => Promise<{ has(slug: string): boolean }>;
    credentials: (
        userId: string,
        provider: string,
        access: PolarAccess
    ) => Promise<ChatCredential[]>;
    limitReached: (userId: string) => Promise<boolean>;
    embed: (
        model: EmbeddingModel,
        values: string[],
        dimensions: number | undefined,
        signal: AbortSignal
    ) => Promise<{ embeddings: number[][]; tokens: number }>;
    modelFor: (member: EmbeddingMember, credential: ChatCredential) => EmbeddingModel | null;
    /** The AI rules over what is embedded: what may be sent, in order. */
    check?: typeof guardTexts;
}

export const EMBEDDING_DEPS: EmbeddingDeps = {
    sources: (userId, access) => polarKeySources(userId, access),
    credentials: (userId, provider, access) => polarCredentialsFor(userId, provider, null, access),
    limitReached: async (userId) => (await polarLimitReached(userId)) !== null,
    embed: async (model, values, dimensions, signal) => {
        const result = await embedMany({
            model,
            values,
            dimensions,
            maxRetries: 0,
            abortSignal: signal
        });
        return { embeddings: result.embeddings, tokens: result.usage.tokens };
    },
    modelFor: embeddingModelFor,
    check: guardTexts
};

/**
 * Embed `values` with the family `asked` names, walking its members and their
 * keys in order. The deployment's shared keys stop at an administrator's
 * ceiling, as a chat answer's do.
 */
export async function embedWithFailover(
    userId: string,
    access: PolarAccess,
    asked: string,
    values: string[],
    dimensions: number | undefined,
    signal: AbortSignal,
    deps: EmbeddingDeps = EMBEDDING_DEPS
): Promise<EmbeddingAnswer | EmbeddingRefusal> {
    const held = await deps.sources(userId, access);
    const family = DEFAULT_EMBEDDING_IDS.has(asked.trim())
        ? (usableFamilies(held)[0] ?? null)
        : embeddingFamilyOf(asked);
    if (!family)
        return DEFAULT_EMBEDDING_IDS.has(asked.trim())
            ? { kind: "no_key" }
            : { kind: "unknown_model" };
    let lastError: unknown = null;
    let fallbacks = 0;
    let anyKey = false;
    let limited = false;
    let limitRead: boolean | null = null;
    for (const member of memberOrder(family, asked)) {
        if (!held.has(member.provider)) continue;
        if (!allowsModel(access.company ?? UNRESTRICTED, member.provider, member.model)) continue;
        for (const credential of await deps.credentials(userId, member.provider, access)) {
            if (credential.source === "instance") {
                limitRead ??= await deps.limitReached(userId);
                if (limitRead) {
                    limited = true;
                    continue;
                }
            }
            if (await companyLimitReached(userId, member.provider, member.model, credential)) {
                limited = true;
                continue;
            }
            const model = deps.modelFor(member, credential);
            if (!model) continue;
            anyKey = true;
            try {
                const sent = await (deps.check ?? guardTexts)(
                    {
                        userId,
                        provider: member.provider,
                        model: member.model,
                        surface: "embeddings"
                    },
                    values
                );
                const result = await deps.embed(model, sent, dimensions, signal);
                return {
                    family,
                    member,
                    credential,
                    embeddings: result.embeddings,
                    tokens: result.tokens,
                    ...(fallbacks > 0 ? { fallbacks } : {})
                };
            } catch (error) {
                if (signal.aborted || ruleStopOf(error)) return { kind: "failed", error };
                lastError = error;
                fallbacks += 1;
                const failure = classifyProviderFailure(error);
                console.warn(
                    `polar gateway: embedding refused (${member.provider}, ${failure.kind})`
                );
                if (!MOVES_ON.has(failure.kind)) return { kind: "failed", error };
            }
        }
    }
    if (lastError !== null) return { kind: "failed", error: lastError };
    if (!anyKey && limited) return { kind: "limit" };
    return { kind: "no_key" };
}

/** A vector as OpenAI's `encoding_format: "base64"` sends it: float32,
 *  little-endian, base64. Pure. */
export function base64Vector(vector: readonly number[]): string {
    const buffer = Buffer.alloc(vector.length * 4);
    vector.forEach((value, index) => buffer.writeFloatLE(value, index * 4));
    return buffer.toString("base64");
}
