/**
 * `POST /v1/completions`: OpenAI's legacy text completions
 * (platform.openai.com/docs/api-reference/completions), for the autocomplete
 * clients that still speak it (Continue's tab completion, older SDKs), mapped
 * onto a chat call. A chat model asked a bare prompt answers it; told to
 * continue the text, and given the `suffix` for a fill-in-the-middle, it
 * writes what a completion model would. The answer is `text_completion`
 * objects, streamed as SSE chunks ending in `[DONE]` when `stream` is set.
 *
 * `n` and `best_of` above 1, `logprobs` and token-array prompts are refused
 * rather than answered with something that only looks like them.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import type { ModelMessage } from "ai";
import { compatCaller } from "@/lib/polar/compat/auth";
import { SSE_HEADERS } from "@/lib/polar/compat/anthropic-stream";
import {
    compatError,
    errorResponse,
    isCompatError,
    openaiErrorBody,
    type CompatError
} from "@/lib/polar/compat/errors";
import { finishReasonOf, openaiUsage } from "@/lib/polar/compat/openai-stream";
import {
    allFrames,
    answerFrames,
    openCall,
    prepareCall,
    readJsonBody,
    type CompatCall,
    type Part,
    type WireWriter
} from "@/lib/polar/compat/run";
import { streamBody } from "@/lib/polar/compat/stream-body";
import { textTokens } from "@/lib/polar/compat/tokens";
import { completionRequestSchema } from "@/lib/polar/compat/gateway-schemas";

/** OpenAI's default when a request names no length. */
export const COMPLETION_DEFAULT_TOKENS = 16;

// i18n-ignore: read by the model, never shown.
const CONTINUE =
    "Continue the text the user sends exactly where it ends. Write only the continuation: no preamble, no quotes, no explanation.";
// i18n-ignore: read by the model, never shown.
const FILL =
    "Write the text that belongs between the user's text and the text after it. Write only that missing part: no preamble, no quotes, no explanation. The text after it is:\n";

/** The prompt as chat messages. Pure. */
export function completionMessages(
    prompt: string,
    suffix: string | null | undefined
): ModelMessage[] {
    return [
        { role: "system", content: suffix ? `${FILL}${suffix}` : CONTINUE },
        { role: "user", content: prompt }
    ];
}

export type CompletionFrame = Record<string, unknown> | "[DONE]";

export function completionFrame(frame: CompletionFrame): string {
    return `data: ${frame === "[DONE]" ? frame : JSON.stringify(frame)}\n\n`;
}

/** The text completion's chunks for one answer. */
export class CompletionWriter {
    readonly id = `cmpl-${randomUuid().replaceAll("-", "")}`;
    private readonly created = Math.floor(Date.now() / 1000);
    private done = false;

    constructor(
        private readonly options: {
            model: string;
            inputTokens: number;
            includeUsage: boolean;
            echo: string | null;
        }
    ) {}

    private chunk(text: string, finish: string | null, usage?: unknown): Record<string, unknown> {
        const chunk: Record<string, unknown> = {
            id: this.id,
            object: "text_completion",
            created: this.created,
            model: this.options.model,
            choices: [{ text, index: 0, logprobs: null, finish_reason: finish }]
        };
        if (usage !== undefined) chunk.usage = usage;
        return chunk;
    }

    start(): CompletionFrame[] {
        return this.options.echo ? [this.chunk(this.options.echo, null)] : [];
    }

    part(part: Part): CompletionFrame[] {
        if (this.done || part.type !== "text-delta" || !part.text) return [];
        return [this.chunk(part.text, null)];
    }

    finish(finish: Extract<Part, { type: "finish" }>): CompletionFrame[] {
        if (this.done) return [];
        this.done = true;
        const reason = finishReasonOf(finish.finishReason, false);
        const out: CompletionFrame[] = [this.chunk("", reason === "tool_calls" ? "stop" : reason)];
        if (this.options.includeUsage) {
            out.push({
                ...this.chunk("", null),
                choices: [],
                usage: openaiUsage(finish.totalUsage, this.options.inputTokens)
            });
        }
        out.push("[DONE]");
        return out;
    }

    error(error: CompatError): CompletionFrame[] {
        if (this.done) return [];
        this.done = true;
        return [openaiErrorBody(error), "[DONE]"];
    }
}

/** The chunks folded into one `text_completion`, or the error they carried. Pure. */
export function aggregateCompletionText(
    frames: readonly CompletionFrame[],
    usage: unknown
): Record<string, unknown> {
    let head: Record<string, unknown> | null = null;
    let text = "";
    let finish: unknown = "stop";
    for (const frame of frames) {
        if (frame === "[DONE]") continue;
        if ("error" in frame) return frame;
        const choice = (frame.choices as Record<string, unknown>[])[0];
        if (!choice) continue;
        head ??= frame;
        text += String(choice.text ?? "");
        if (choice.finish_reason) finish = choice.finish_reason;
    }
    return {
        id: head?.id,
        object: "text_completion",
        created: head?.created,
        model: head?.model,
        choices: [{ text, index: 0, logprobs: null, finish_reason: finish }],
        usage
    };
}

export async function createCompletion(request: Request): Promise<Response> {
    const caller = await compatCaller(request);
    if (isCompatError(caller)) return errorResponse(caller, "openai");
    const body = await readJsonBody(request, completionRequestSchema);
    if (isCompatError(body)) return errorResponse(body, "openai");
    const prompt = typeof body.prompt === "string" ? body.prompt : body.prompt[0]!;
    if (!prompt && !body.suffix) {
        return errorResponse(
            compatError("invalid_request_error", "prompt: must not be empty."),
            "openai"
        );
    }
    const call: CompatCall = {
        caller,
        model: body.model,
        reasoning: "none",
        messages: completionMessages(prompt, body.suffix),
        maxOutputTokens: body.max_tokens ?? COMPLETION_DEFAULT_TOKENS,
        temperature: body.temperature ?? undefined,
        topP: body.top_p ?? undefined,
        presencePenalty: body.presence_penalty ?? undefined,
        frequencyPenalty: body.frequency_penalty ?? undefined,
        seed: body.seed ?? undefined,
        stopSequences:
            body.stop == null ? undefined : typeof body.stop === "string" ? [body.stop] : body.stop,
        signal: request.signal,
        headers: request.headers
    };
    const prepared = await prepareCall(call);
    if (isCompatError(prepared)) return errorResponse(prepared, "openai");
    const opened = await openCall(call, prepared);
    if (isCompatError(opened)) return errorResponse(opened, "openai");

    const inputTokens = Math.max(1, textTokens(prompt + (body.suffix ?? "")));
    const streaming = body.stream === true;
    const writer = new CompletionWriter({
        model: body.model,
        inputTokens,
        includeUsage: streaming && body.stream_options?.include_usage === true,
        echo: body.echo ? prompt : null
    });
    let usage: unknown = openaiUsage({}, inputTokens);
    const wire: WireWriter<CompletionFrame> = {
        start: () => writer.start(),
        part: (part) => writer.part(part),
        finish: (finish) => {
            usage = openaiUsage(finish.totalUsage, inputTokens);
            return writer.finish(finish);
        },
        error: (error) => writer.error(error)
    };
    const frames = answerFrames(opened, wire);
    const cacheHeader = { "x-polar-cache": opened.cached ? "hit" : "miss" };
    if (streaming)
        return new Response(streamBody(frames, completionFrame), {
            headers: { ...SSE_HEADERS, ...cacheHeader }
        });
    const completion = aggregateCompletionText(await allFrames(frames), usage);
    if ("error" in completion) {
        const error = completion.error as CompatError;
        return errorResponse({ type: error.type, message: error.message }, "openai");
    }
    return Response.json(completion, { headers: cacheHeader });
}
