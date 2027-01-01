/**
 * `POST /v1/embeddings`: OpenAI's embeddings API in front of Polar's keys
 * (platform.openai.com/docs/api-reference/embeddings), answered from one
 * embedding family with failover inside it (`gateway/embeddings.ts`). The
 * answer names back the id asked and says the vector length in
 * `x-polar-embedding-dimensions`, with the family in `x-polar-embedding-family`.
 */

import { EMBEDDING_INPUT_CHARS, EMBEDDING_TOTAL_CHARS, type EmbeddingRequest } from "@/lib/polar/compat/gateway-schemas";
import { compatCaller, type CompatCaller } from "@/lib/polar/compat/auth";
import { compatError, errorResponse, isCompatError, providerError, type CompatError } from "@/lib/polar/compat/errors";
import { readJsonBody } from "@/lib/polar/compat/run";
import { embeddingRequestSchema } from "@/lib/polar/compat/gateway-schemas";
import { textTokens } from "@/lib/polar/compat/tokens";
import { answeredHeaders } from "@/lib/polar/gateway/answer-headers";
import { noteAppError } from "@/lib/polar/gateway/app-errors";
import { gatewayAdmission, usageClient } from "@/lib/polar/gateway/call";
import { appRoom } from "@/lib/polar/gateway/app-plan";
import { base64Vector, embedWithFailover, embeddingFamilyOf, EMBEDDING_FAMILIES, type EmbeddingAnswer } from "@/lib/polar/gateway/embeddings";
import { recordPolarUsage } from "@/lib/polar/usage";
import { EMBEDDING_DEPS, type EmbeddingDeps } from "@/lib/polar/gateway/embeddings";
import type { AppRules } from "@/lib/polar/gateway/app-rules";
import { appPermits } from "@/lib/polar/gateway/app-resolve";

const EMBEDDING_PROVIDERS = new Set(
    EMBEDDING_FAMILIES.flatMap((family) => family.members.map((member) => member.provider))
);

/** The embedding walk held to what an app may use. */
function appEmbeddingDeps(rules: AppRules | null | undefined): EmbeddingDeps {
    if (!rules || rules.access === "all") return EMBEDDING_DEPS;
    return {
        ...EMBEDDING_DEPS,
        sources: async (userId, access) => {
            const held = await EMBEDDING_DEPS.sources(userId, access);
            return {
                has: (slug) =>
                    held.has(slug) && rules.connections.some((entry) => entry.provider === slug)
            };
        },
        credentials: async (userId, provider, access) => {
            const all = await EMBEDDING_DEPS.credentials(userId, provider, access);
            const mine = rules.connections.filter((entry) => entry.provider === provider);
            if (mine.some((entry) => entry.keyId === null)) return all;
            return all.filter((key) => mine.some((entry) => entry.keyId === key.keyId));
        },
        modelFor: (member, credential) =>
            appPermits(rules, member.provider, member.model, credential.keyId ?? null)
                ? EMBEDDING_DEPS.modelFor(member, credential)
                : null
    };
}



/** The inputs as strings, or why they cannot be embedded. Pure. */
export function embeddingInputs(input: EmbeddingRequest["input"]): string[] | CompatError {
    const values = typeof input === "string" ? [input] : input;
    if (values.some((value) => typeof value !== "string")) {
        return compatError("invalid_request_error", "input: token arrays are not supported; send text.");
    }
    const texts = values as string[];
    if (texts.length === 0) return compatError("invalid_request_error", "input: must not be empty.");
    let total = 0;
    for (const text of texts) {
        if (text.length > EMBEDDING_INPUT_CHARS) {
            return compatError("request_too_large", `input: each input may hold at most ${EMBEDDING_INPUT_CHARS} characters.`);
        }
        total += text.length;
    }
    if (total > EMBEDDING_TOTAL_CHARS) return compatError("request_too_large", "input: the inputs are too large together.");
    return texts;
}

/** The OpenAI answer for an embedding result. Pure. */
export function embeddingBody(model: string, answer: Pick<EmbeddingAnswer, "embeddings" | "tokens">, base64: boolean) {
    return {
        object: "list",
        data: answer.embeddings.map((embedding, index) => ({
            object: "embedding",
            index,
            embedding: base64 ? base64Vector(embedding) : embedding
        })),
        model,
        usage: { prompt_tokens: answer.tokens, total_tokens: answer.tokens }
    };
}

/** What the route does once the caller is known: shared by the OpenAI route
 *  and the Ollama emulation. */
export async function runEmbeddings(
    ...input: Parameters<typeof embedded>
): Promise<EmbeddingAnswer | CompatError> {
    const answer = await embedded(...input);
    if (isCompatError(answer)) noteAppError(input[0], answer);
    return answer;
}

async function embedded(
    caller: CompatCaller,
    model: string,
    values: string[],
    dimensions: number | undefined,
    signal: AbortSignal
): Promise<EmbeddingAnswer | CompatError> {
    // The same switches as the chat wire: a Code session's call is Code, any other Chat.
    const admitted = await gatewayAdmission(caller, {
        perUser: true,
        feature: caller.runId ? "code" : "chat"
    });
    if (admitted) return admitted;
    const rules = await appRoom(caller.profile, (slug) => EMBEDDING_PROVIDERS.has(slug));
    if (isCompatError(rules)) return rules;
    const answer = await embedWithFailover(
        caller.userId,
        caller.access,
        model,
        values,
        dimensions,
        signal,
        appEmbeddingDeps(rules)
    );
    if ("kind" in answer) {
        switch (answer.kind) {
            case "unknown_model":
                return compatError("not_found_error", "This is not an embedding model Polaris can route to.");
            case "no_key":
                return compatError(
                    "permission_error",
                    "No model key is set up in Polaris for this embedding model. Add one in Polar's settings, or ask an administrator to share one."
                );
            case "limit":
                return compatError("rate_limit_error", "This account has reached the usage limit an administrator set for the shared model key.");
            default:
                return providerError(answer.error);
        }
    }
    const tokens = answer.tokens || values.reduce((sum, text) => sum + textTokens(text), 0);
    void recordPolarUsage({
        userId: caller.userId,
        threadId: null,
        messageId: null,
        provider: answer.member.provider,
        model: answer.member.model,
        payer: answer.credential.source,
        usage: { inputTokens: tokens, outputTokens: 0, costUsd: null },
        keyId: answer.credential.keyId ?? null,
        fallbacks: answer.fallbacks ?? 0,
        surface: "api",
        gateway: usageClient(caller)
    }).catch((error: unknown) => {
        console.error("polar api: usage not recorded", error instanceof Error ? error.message : error);
    });
    return { ...answer, tokens };
}

/** The family a call embeds with: the profile's pinned model when it is an
 *  embedding model (a profile pinned to a chat model leaves embeddings to the
 *  client), else what was asked. Pure. */
export function embeddingModelFor(caller: Pick<CompatCaller, "profile">, asked: string): string {
    const pinned = caller.profile?.model?.trim();
    return pinned && embeddingFamilyOf(pinned) ? pinned : asked;
}

export async function createEmbeddings(request: Request): Promise<Response> {
    const caller = await compatCaller(request);
    if (isCompatError(caller)) return errorResponse(caller, "openai");
    const body = await readJsonBody(request, embeddingRequestSchema, caller);
    if (isCompatError(body)) return errorResponse(body, "openai");
    const values = embeddingInputs(body.input);
    if (isCompatError(values)) return errorResponse(values, "openai");
    const answer = await runEmbeddings(caller, embeddingModelFor(caller, body.model), values, body.dimensions, request.signal);
    if (isCompatError(answer)) return errorResponse(answer, "openai");
    return Response.json(embeddingBody(body.model, answer, body.encoding_format === "base64"), {
        headers: {
            ...answeredHeaders(answer.member, answer.fallbacks ?? 0),
            "x-polar-embedding-family": answer.family.id,
            "x-polar-embedding-dimensions": String(answer.embeddings[0]?.length ?? answer.family.dimensions)
        }
    });
}
