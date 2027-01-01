/**
 * The Gemini API in front of Polar's routing, for Gemini CLI
 * (`GOOGLE_GEMINI_BASE_URL` set to the origin plus /api) and any client on
 * Google's SDKs:
 *
 * - `GET /v1beta/models` and `GET /v1beta/models/{model}`;
 * - `POST /v1beta/models/{model}:generateContent`,
 *   `:streamGenerateContent` (`?alt=sse` for SSE, else a streamed JSON
 *   array) and `:countTokens`.
 *
 * The key is a Polaris API key with `polar.use`, sent as Gemini clients send
 * theirs: `x-goog-api-key`, or `?key=` in the address. Those two are read
 * here only. A model id is a Gemini model name (served on the person's
 * Google AI key when they hold one, else routed like any id), a tier, or
 * `provider/model` - written with `~` for `/`, since a slash cannot sit in
 * one path segment (`openrouter~qwen~qwen3-coder`); an encoded `%2F` works
 * too.
 */

import { compatCaller } from "@/lib/polar/compat/auth";
import { compatError, isCompatError, type CompatError } from "@/lib/polar/compat/errors";
import {
    geminiReasoning,
    geminiRequestSchema,
    geminiToModelMessages,
    geminiToolChoiceOf,
    geminiToolsOf,
    responseFormatMessage,
    type GeminiRequest
} from "@/lib/polar/compat/gemini-request";
import {
    GeminiStreamWriter,
    aggregateGemini,
    geminiErrorResponse,
    geminiJsonArray,
    geminiSseFrame,
    type GeminiChunk
} from "@/lib/polar/compat/gemini-stream";
import { SSE_HEADERS } from "@/lib/polar/compat/anthropic-stream";
import { allFrames, answerFrames, openCall, prepareCall, readJsonBody, type CompatCall, type WireWriter } from "@/lib/polar/compat/run";
import { streamBody } from "@/lib/polar/compat/stream-body";
import { textTokens } from "@/lib/polar/compat/tokens";
import { TIER_MODEL_IDS } from "@/lib/polar/compat/route-model";
import { polarCatalogue, type PolarProviderOption } from "@/lib/polar/models";
import { appCatalogue } from "@/lib/polar/gateway/app-resolve";
import { z } from "zod";

/** The id as it travels in a path segment: `/` written as `~`. Pure. */
export function geminiModelName(id: string): string {
    return id.replaceAll("/", "~");
}

/** The model id a path names, back in Polar's spelling. Pure. */
export function modelIdOf(segment: string): string {
    let decoded = segment;
    if (segment.includes("%")) {
        try {
            decoded = decodeURIComponent(segment);
        } catch {
            decoded = segment;
        }
    }
    return decoded.replace(/^models\//, "").replaceAll("~", "/");
}

/** The action a `{model}:{action}` segment names. Pure. */
export function splitAction(segment: string): { model: string; action: string | null } {
    const at = segment.lastIndexOf(":");
    if (at <= 0) return { model: modelIdOf(segment), action: null };
    return { model: modelIdOf(segment.slice(0, at)), action: segment.slice(at + 1) };
}

/** A bare Gemini model name is that model on Google AI, when the person can
 *  use it there; anything else routes as sent. Pure. */
export function routedModelId(id: string, options: readonly Pick<PolarProviderOption, "provider" | "models">[]): string {
    if (id.includes("/")) return id;
    const google = options.find((entry) => entry.provider === "google-ai");
    return google?.models.some((model) => model.model === id) ? `google-ai/${id}` : id;
}

const METHODS = ["generateContent", "streamGenerateContent", "countTokens"];

interface GeminiModel {
    name: string;
    baseModelId: string;
    version: string;
    displayName: string;
    description: string;
    inputTokenLimit: number;
    outputTokenLimit: number;
    supportedGenerationMethods: string[];
    thinking: boolean;
}

/** Every model this person can address, in Gemini's shape. Pure. */
export function geminiModelList(options: readonly PolarProviderOption[]): GeminiModel[] {
    const tiers = TIER_MODEL_IDS.map(
        (tier): GeminiModel => ({
            name: `models/${tier.id}`,
            baseModelId: tier.id,
            version: "polaris",
            displayName: tier.name,
            description: tier.name,
            inputTokenLimit: 0,
            outputTokenLimit: 0,
            supportedGenerationMethods: METHODS,
            thinking: true
        })
    );
    const models = options.flatMap((provider) =>
        provider.models.map((model): GeminiModel => {
            const id = provider.provider === "google-ai" ? model.model : `${provider.provider}/${model.model}`;
            return {
                name: `models/${geminiModelName(id)}`,
                baseModelId: geminiModelName(id),
                version: provider.provider,
                displayName: `${model.name} (${provider.name})`,
                description: `${model.name} (${provider.name})`,
                inputTokenLimit: model.contextTokens || 0,
                outputTokenLimit: model.outputTokens || 0,
                supportedGenerationMethods: METHODS,
                thinking: model.reasoning
            };
        })
    );
    return [...tiers, ...models];
}

/** Most models one page lists, and the default. */
const PAGE_MOST = 1000;
const PAGE_DEFAULT = 50;

export async function listGeminiModels(request: Request): Promise<Response> {
    const caller = await compatCaller(request, { gemini: true });
    if (isCompatError(caller)) return geminiErrorResponse(caller);
    const query = new URL(request.url).searchParams;
    const size = Math.min(PAGE_MOST, Math.max(1, Number.parseInt(query.get("pageSize") ?? "", 10) || PAGE_DEFAULT));
    const offset = Math.max(0, Number.parseInt(query.get("pageToken") ?? "", 10) || 0);
    const all = geminiModelList(appCatalogue(caller.profile?.app, await polarCatalogue(caller.userId, caller.access)));
    const page = all.slice(offset, offset + size);
    const next = offset + size < all.length ? String(offset + size) : undefined;
    return Response.json(next ? { models: page, nextPageToken: next } : { models: page });
}

export async function getGeminiModel(request: Request, segment: string): Promise<Response> {
    const caller = await compatCaller(request, { gemini: true });
    if (isCompatError(caller)) return geminiErrorResponse(caller);
    const id = modelIdOf(segment);
    const found = geminiModelList(appCatalogue(caller.profile?.app, await polarCatalogue(caller.userId, caller.access))).find(
        (model) => model.name === `models/${geminiModelName(id)}`
    );
    if (!found) return geminiErrorResponse(compatError("not_found_error", "This model is not one Polaris can route to for this account."));
    return Response.json(found);
}

/** What a request reads, for its estimate. Pure. */
export function geminiInputTokens(request: Pick<GeminiRequest, "contents" | "systemInstruction" | "tools">): number {
    return Math.max(1, textTokens(JSON.stringify([request.systemInstruction ?? null, request.contents, request.tools ?? null])));
}

const countSchema = z
    .object({ contents: z.array(z.unknown()).optional(), generateContentRequest: z.unknown().optional() })
    .passthrough();

async function countTokens(request: Request): Promise<Response> {
    const body = await readJsonBody(request, countSchema);
    if (isCompatError(body)) return geminiErrorResponse(body);
    const inner = geminiRequestSchema.safeParse(body.generateContentRequest ?? body);
    if (!inner.success) return geminiErrorResponse(compatError("invalid_request_error", "The request could not be read."));
    return Response.json({ totalTokens: geminiInputTokens(inner.data) });
}

/** `POST /v1beta/models/{model}:{action}`. */
export async function geminiAction(request: Request, segment: string): Promise<Response> {
    const caller = await compatCaller(request, { gemini: true });
    if (isCompatError(caller)) return geminiErrorResponse(caller);
    const { model, action } = splitAction(segment);
    if (action === "countTokens") return countTokens(request);
    if (action !== "generateContent" && action !== "streamGenerateContent") {
        return geminiErrorResponse(compatError("not_found_error", "This method is not one Polaris answers."));
    }
    const body = await readJsonBody(request, geminiRequestSchema);
    if (isCompatError(body)) return geminiErrorResponse(body);
    const messages = geminiToModelMessages(body);
    if (!messages.some((message) => message.role !== "system")) {
        return geminiErrorResponse(compatError("invalid_request_error", "contents: must not be empty."));
    }
    const format = responseFormatMessage(body.generationConfig);
    const options = await polarCatalogue(caller.userId, caller.access);
    const config = body.generationConfig;
    const call: CompatCall = {
        caller,
        model: routedModelId(model, options),
        reasoning: geminiReasoning(config),
        messages: format ? [format, ...messages] : messages,
        tools: geminiToolsOf(body.tools),
        toolChoice: geminiToolChoiceOf(body.toolConfig),
        maxOutputTokens: config?.maxOutputTokens,
        temperature: config?.temperature,
        topP: config?.topP,
        topK: config?.topK,
        presencePenalty: config?.presencePenalty,
        frequencyPenalty: config?.frequencyPenalty,
        seed: config?.seed,
        stopSequences: config?.stopSequences,
        signal: request.signal,
        headers: request.headers
    };
    const prepared = await prepareCall(call);
    if (isCompatError(prepared)) return geminiErrorResponse(prepared);
    const opened = await openCall(call, prepared);
    if (isCompatError(opened)) return geminiErrorResponse(opened);

    const writer = new GeminiStreamWriter({
        model,
        inputTokens: geminiInputTokens(body),
        includeThoughts: config?.thinkingConfig?.includeThoughts === true
    });
    const wire: WireWriter<GeminiChunk> = {
        start: () => writer.start(),
        part: (part) => writer.part(part),
        finish: (finish) => writer.finish({ finishReason: finish.finishReason, usage: finish.totalUsage }),
        error: (error: CompatError) => writer.error(error)
    };
    const frames = answerFrames(opened, wire);
    const cacheHeader = { "x-polar-cache": opened.cached ? "hit" : "miss" };
    if (action === "streamGenerateContent") {
        if (new URL(request.url).searchParams.get("alt") === "sse") {
            return new Response(streamBody(frames, geminiSseFrame), { headers: { ...SSE_HEADERS, ...cacheHeader } });
        }
        return new Response(streamBody(geminiJsonArray(frames), (text: string) => text, "\n"), {
            headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-cache", ...cacheHeader }
        });
    }
    const answer = aggregateGemini(await allFrames(frames));
    if ("error" in answer) {
        const error = answer.error as { code: number; status: string; message: string };
        return Response.json(answer, { status: error.code });
    }
    return Response.json(answer, { headers: cacheHeader });
}
