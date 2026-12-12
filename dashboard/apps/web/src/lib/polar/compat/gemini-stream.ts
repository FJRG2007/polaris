/**
 * An AI SDK answer as Gemini `GenerateContentResponse` chunks
 * (ai.google.dev/api/generate-content#v1beta.GenerateContentResponse):
 *
 *     {candidates: [{content: {role: "model", parts: [{text}]}, index: 0}], modelVersion, responseId}
 *     ... parts [{text, thought: true}] (only with includeThoughts) | [{functionCall: {name, args, id}}]
 *     {candidates: [{content, finishReason, index: 0}], usageMetadata}
 *
 * Streamed as SSE (`?alt=sse`, `data: <chunk>` lines) or as one JSON array
 * written element by element, the two framings `streamGenerateContent`
 * answers with. A non-streamed answer is the chunks folded into one.
 *
 * Pure.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import type { FinishReason, LanguageModelUsage, TextStreamPart, ToolSet } from "ai";
import type { CompatError, CompatErrorType } from "@/lib/polar/compat/errors";

export type GeminiChunk = Record<string, unknown>;

/** Gemini's status and code for each kind of failure (cloud.google.com/apis/design/errors). */
const GEMINI_STATUS: Record<CompatErrorType, [number, string]> = {
    invalid_request_error: [400, "INVALID_ARGUMENT"],
    authentication_error: [401, "UNAUTHENTICATED"],
    billing_error: [403, "PERMISSION_DENIED"],
    permission_error: [403, "PERMISSION_DENIED"],
    not_found_error: [404, "NOT_FOUND"],
    request_too_large: [400, "INVALID_ARGUMENT"],
    rate_limit_error: [429, "RESOURCE_EXHAUSTED"],
    api_error: [500, "INTERNAL"],
    timeout_error: [504, "DEADLINE_EXCEEDED"],
    overloaded_error: [503, "UNAVAILABLE"]
};

export function geminiErrorBody(error: CompatError) {
    const [code, status] = GEMINI_STATUS[error.type];
    return { error: { code, message: error.message, status } };
}

export function geminiErrorResponse(error: CompatError): Response {
    const headers: Record<string, string> = {};
    if (error.retryAfter !== undefined) headers["retry-after"] = String(error.retryAfter);
    return Response.json(geminiErrorBody(error), { status: GEMINI_STATUS[error.type][0], headers });
}

export function geminiFinishReason(finish: FinishReason | undefined): string {
    switch (finish) {
        case "length":
            return "MAX_TOKENS";
        case "content-filter":
            return "SAFETY";
        case "stop":
        case "tool-calls":
            return "STOP";
        default:
            return "OTHER";
    }
}

export function geminiUsage(
    usage: Partial<LanguageModelUsage> | undefined,
    estimatedInput: number
) {
    const prompt = usage?.inputTokens ?? estimatedInput;
    const candidates = usage?.outputTokens ?? 0;
    const out: Record<string, number> = {
        promptTokenCount: prompt,
        candidatesTokenCount: candidates,
        totalTokenCount: prompt + candidates
    };
    const thoughts = usage?.outputTokenDetails?.reasoningTokens;
    if (thoughts) out.thoughtsTokenCount = thoughts;
    const cached = usage?.inputTokenDetails?.cacheReadTokens;
    if (cached) out.cachedContentTokenCount = cached;
    return out;
}

export class GeminiStreamWriter {
    readonly responseId = randomUuid().replaceAll("-", "").slice(0, 24);
    private done = false;

    constructor(
        private readonly options: { model: string; inputTokens: number; includeThoughts: boolean }
    ) {}

    private chunk(
        parts: unknown[],
        extra: Record<string, unknown> = {},
        candidate: Record<string, unknown> = {}
    ): GeminiChunk {
        return {
            candidates: [{ content: { role: "model", parts }, index: 0, ...candidate }],
            ...extra,
            modelVersion: this.options.model,
            responseId: this.responseId
        };
    }

    start(): GeminiChunk[] {
        return [];
    }

    part(part: TextStreamPart<ToolSet>): GeminiChunk[] {
        if (this.done) return [];
        switch (part.type) {
            case "text-delta":
                return part.text ? [this.chunk([{ text: part.text }])] : [];
            case "reasoning-delta":
                return this.options.includeThoughts && part.text
                    ? [this.chunk([{ text: part.text, thought: true }])]
                    : [];
            case "tool-call":
                if (part.providerExecuted) return [];
                return [
                    this.chunk([
                        {
                            functionCall: {
                                name: part.toolName,
                                args: part.input ?? {},
                                id: part.toolCallId
                            }
                        }
                    ])
                ];
            default:
                return [];
        }
    }

    finish(input: {
        finishReason: FinishReason | undefined;
        usage: Partial<LanguageModelUsage> | undefined;
    }): GeminiChunk[] {
        if (this.done) return [];
        this.done = true;
        return [
            this.chunk(
                [{ text: "" }],
                { usageMetadata: geminiUsage(input.usage, this.options.inputTokens) },
                { finishReason: geminiFinishReason(input.finishReason) }
            )
        ];
    }

    error(error: CompatError): GeminiChunk[] {
        if (this.done) return [];
        this.done = true;
        return [geminiErrorBody(error)];
    }
}

/** One chunk as an SSE event, as Google frames them. */
export function geminiSseFrame(chunk: GeminiChunk): string {
    return `data: ${JSON.stringify(chunk)}\r\n\r\n`;
}

/** The chunks as one JSON array, element by element: `[`, then each chunk
 *  after a comma, then `]` once the answer ends. */
export async function* geminiJsonArray(
    chunks: AsyncGenerator<GeminiChunk>
): AsyncGenerator<string> {
    let first = true;
    for await (const chunk of chunks) {
        yield `${first ? "[" : ",\r\n"}${JSON.stringify(chunk)}`;
        first = false;
    }
    // A failure arrives as a chunk of its own, so the array still closes.
    yield first ? "[]" : "]";
}

/** The chunks folded into one response, or the error body they carried. */
export function aggregateGemini(chunks: readonly GeminiChunk[]): GeminiChunk {
    const parts: Record<string, unknown>[] = [];
    let head: GeminiChunk | null = null;
    let finishReason: unknown = "STOP";
    let usage: unknown;
    for (const chunk of chunks) {
        if ("error" in chunk) return chunk;
        head ??= chunk;
        const candidate = (chunk.candidates as Record<string, unknown>[] | undefined)?.[0];
        if (candidate?.finishReason) finishReason = candidate.finishReason;
        if (chunk.usageMetadata) usage = chunk.usageMetadata;
        const content = candidate?.content as { parts?: Record<string, unknown>[] } | undefined;
        for (const entry of content?.parts ?? []) {
            const last = parts.at(-1);
            if (typeof entry.text === "string") {
                if (!entry.text) continue;
                if (
                    last &&
                    typeof last.text === "string" &&
                    Boolean(last.thought) === Boolean(entry.thought)
                ) {
                    last.text += entry.text;
                } else parts.push({ ...entry });
            } else parts.push(entry);
        }
    }
    return {
        candidates: [
            {
                content: { role: "model", parts: parts.length > 0 ? parts : [{ text: "" }] },
                finishReason,
                index: 0
            }
        ],
        usageMetadata: usage,
        modelVersion: head?.modelVersion,
        responseId: head?.responseId
    };
}
