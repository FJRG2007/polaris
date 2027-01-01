import {
    PolarError,
    PolarInvalidRequestError,
    PolarLimitError,
    PolarNotFoundError,
    PolarPermissionError,
    PolarSchemaError,
    PolarTimeoutError,
    PolarUnavailableError,
    errorFor
} from "./errors.js";
import { readSse } from "./sse.js";
import { PolarStream } from "./stream.js";
import { Transport, type TransportOptions } from "./transport.js";
import { check, jsonSchemaOf, parseJson, type Schema } from "./schema.js";
import type * as types from "./types.js";

export interface PolarOptions extends TransportOptions {
    /** Tags on every call. */
    tags?: Record<string, string>;
    /** The model when a call names none. Default "auto". */
    model?: string | string[];
}

export interface Model {
    id: string;
    name: string;
    ownedBy: string;
}

interface WireUsage {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
}

interface WireCall {
    index?: number;
    id?: string;
    function?: { name?: string; arguments?: string; };
}

interface WireMessage {
    content?: string | null;
    reasoning_content?: string | null;
    tool_calls?: WireCall[] | null;
}

interface WireCompletion {
    model?: string;
    choices?: { message?: WireMessage; delta?: WireMessage; finish_reason?: string | null; }[];
    usage?: WireUsage | null;
    error?: { message?: string; type?: string; code?: string | null; };
}

/** One model answer, before tools and schemas. */
interface Turn extends types.Route {
    text: string;
    reasoning: string;
    finishReason: string;
    calls: types.ToolCall[];
    usage: types.Usage | undefined;
}

export const AUTO = "auto";

/** Who answered: the gateway's headers, else the older routing ones, else the id echoed back. */
export function routeOf(headers: Headers, echoed?: string): types.Route {
    const via = headers.get("x-routed-via");
    const slash = via?.indexOf("/") ?? -1;
    const routed = via && slash > 0 ? { provider: via.slice(0, slash), model: via.slice(slash + 1) } : null;
    const count = headers.get("x-polar-fallbacks") ?? headers.get("x-fallback-attempts");
    return {
        model: headers.get("x-polar-model") ?? routed?.model ?? (echoed && echoed !== AUTO ? echoed : undefined),
        provider: headers.get("x-polar-provider") ?? routed?.provider,
        fallbacks: count !== null && /^\d+$/.test(count) ? Number(count) : undefined
    };
}

function usageOf(usage: WireUsage | null | undefined): types.Usage | undefined {
    if (!usage) return undefined;
    const inputTokens = usage.prompt_tokens ?? 0;
    const outputTokens = usage.completion_tokens ?? 0;
    return { inputTokens, outputTokens, totalTokens: usage.total_tokens ?? inputTokens + outputTokens };
}

const addUsage = (sum: types.Usage | undefined, next: types.Usage | undefined): types.Usage | undefined =>
    !sum || !next
        ? (next ?? sum)
        : {
              inputTokens: sum.inputTokens + next.inputTokens,
              outputTokens: sum.outputTokens + next.outputTokens,
              totalTokens: sum.totalTokens + next.totalTokens
          };

function toolCallOf(id: string, name: string, args: string): types.ToolCall {
    const parsed = parseJson(args || "{}");
    return { id, name, arguments: args, args: parsed.ok ? parsed.value : undefined };
}

/** Whether another model of the list might answer what this one did not. */
function worthNext(error: unknown): boolean {
    if (
        error instanceof PolarUnavailableError ||
        error instanceof PolarLimitError ||
        error instanceof PolarNotFoundError ||
        error instanceof PolarPermissionError ||
        error instanceof PolarTimeoutError
    ) {
        return true;
    }
    return (
        error instanceof PolarInvalidRequestError &&
        ["context_length_exceeded", "no_tool_model", "no_vision_model"].includes(error.code ?? "")
    );
}

const IMAGE_MAGIC: readonly [string, number[]][] = [
    ["image/png", [0x89, 0x50, 0x4e, 0x47]],
    ["image/jpeg", [0xff, 0xd8, 0xff]],
    ["image/webp", [0x52, 0x49, 0x46, 0x46]],
    ["image/gif", [0x47, 0x49, 0x46]]
];

function decodeBase64(text: string): Uint8Array {
    return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
}

export class Polar {
    readonly #transport: Transport;
    readonly #tags: Record<string, string>;
    readonly #model: string | string[];

    constructor(options: PolarOptions = {}) {
        this.#transport = new Transport(options);
        this.#tags = { ...options.tags };
        this.#model = options.model ?? AUTO;
    }

    get baseUrl(): string {
        return this.#transport.baseUrl;
    }

    /** One question, the answer's text. */
    async text(prompt: string, options: Omit<types.ChatParams<undefined>, "prompt" | "schema"> = {}): Promise<string> {
        return (await this.chat({ ...options, prompt })).text;
    }

    /** One answer, with tools run and a schema checked when given. */
    async chat<S extends Schema | undefined = undefined>(params: types.ChatParams<S>): Promise<types.Typed<S>> {
        const steps = this.#run(params as types.ChatParams, false);
        let next = await steps.next();
        while (!next.done) next = await steps.next();
        return next.value as types.Typed<S>;
    }

    /** The same answer as it is written. */
    stream<S extends Schema | undefined = undefined>(params: types.ChatParams<S>): PolarStream<types.Typed<S>> {
        const abort = new AbortController();
        const signal = params.signal;
        if (signal?.aborted) abort.abort(signal.reason);
        else signal?.addEventListener("abort", () => abort.abort(signal.reason), { once: true });
        const steps = this.#run({ ...(params as types.ChatParams), signal: abort.signal }, true);
        return new PolarStream<types.Typed<S>>(steps as AsyncGenerator<types.StreamPart, types.Typed<S>>, abort);
    }

    /** A value that fits `schema`, in `.object`. */
    async object<S extends Schema>(params: types.ObjectParams<S>): Promise<types.Typed<S>> {
        return this.chat<S>(params);
    }

    async *#run(params: types.ChatParams, streaming: boolean): AsyncGenerator<types.StreamPart, types.Answer> {
        const messages: types.Message[] = [];
        if (params.system) messages.push({ role: "system", content: params.system });
        messages.push(...(params.messages ?? []));
        if (params.prompt !== undefined) messages.push({ role: "user", content: params.prompt });
        if (!messages.some((message) => message.role !== "system")) {
            throw new PolarInvalidRequestError("Give a prompt or messages.");
        }

        const schema = params.schema;
        const json = schema ? (params.jsonSchema ?? jsonSchemaOf(schema)) : undefined;
        // Also said in words: a server or model without JSON schema support ignores response_format.
        const instruction: types.Message | null = schema
            ? {
                  role: "system",
                  content: `Answer with a single JSON value and nothing else.${json ? ` It must fit this JSON Schema: ${JSON.stringify(json)}` : ""}`
              }
            : null;

        const tools = params.tools ?? [];
        const maxSteps = params.maxSteps ?? 8;
        let usage: types.Usage | undefined;
        let repaired = false;
        for (let step = 1; ; step += 1) {
            const turn = yield* this.#turn(params, instruction ? [instruction, ...messages] : messages, json, streaming);
            usage = addUsage(usage, turn.usage);
            messages.push({
                role: "assistant",
                content: turn.text || (turn.calls.length > 0 ? null : ""),
                ...(turn.calls.length > 0
                    ? {
                          tool_calls: turn.calls.map((call) => ({
                              id: call.id,
                              type: "function" as const,
                              function: { name: call.name, arguments: call.arguments }
                          }))
                      }
                    : {})
            });
            const answer: types.Answer = {
                text: turn.text,
                reasoning: turn.reasoning,
                finishReason: turn.finishReason,
                toolCalls: turn.calls,
                model: turn.model,
                provider: turn.provider,
                fallbacks: turn.fallbacks,
                usage,
                messages,
                object: undefined
            };

            if (turn.calls.length > 0) {
                // A call with no handler, or one round too many, is the caller's to deal with.
                const runnable = turn.calls.every((call) => {
                    const tool = tools.find((entry) => entry.name === call.name);
                    return !tool || tool.run !== undefined;
                });
                if (step >= maxSteps || !runnable) {
                    yield { type: "finish", answer };
                    return answer;
                }
                for (const call of turn.calls) {
                    const result = await runTool(tools, call, params.signal);
                    messages.push({ role: "tool", tool_call_id: call.id, content: result });
                    yield { type: "tool-result", call, result };
                }
                continue;
            }

            if (schema) {
                const parsed = parseJson(turn.text);
                const checked = parsed.ok ? await check(schema, parsed.value) : parsed;
                if (!checked.ok) {
                    // A stream has already shown the text, so it is not asked again.
                    if (repaired || streaming) {
                        throw new PolarSchemaError("The answer does not fit the schema.", turn.text, checked.issues);
                    }
                    repaired = true;
                    messages.push({
                        role: "user",
                        content: `That does not fit: ${checked.issues.join("; ")}. Answer again with only the corrected JSON.`
                    });
                    continue;
                }
                answer.object = checked.value;
            }
            yield { type: "finish", answer };
            return answer;
        }
    }

    /** One round with the model, trying each listed model in order. */
    async *#turn(
        params: types.ChatParams,
        messages: types.Message[],
        json: Record<string, unknown> | undefined,
        streaming: boolean
    ): AsyncGenerator<types.StreamPart, Turn> {
        const models = [params.model ?? this.#model].flat().filter(Boolean);
        if (models.length === 0) models.push(AUTO);
        for (let index = 0; ; index += 1) {
            let started = false;
            try {
                const parts = this.#ask(params, models[index]!, messages, json, streaming);
                let next = await parts.next();
                try {
                    while (!next.done) {
                        started = true;
                        yield next.value;
                        next = await parts.next();
                    }
                } finally {
                    // Stopping the outer loop also closes the request.
                    if (!next.done) await parts.return(undefined as never);
                }
                const turn = next.value;
                return index > 0 ? { ...turn, fallbacks: index + (turn.fallbacks ?? 0) } : turn;
            } catch (error) {
                // Nothing of the answer was shown yet, so another model may take it.
                if (started || index + 1 >= models.length || !worthNext(error)) throw error;
            }
        }
    }

    async *#ask(
        params: types.ChatParams,
        model: string,
        messages: types.Message[],
        json: Record<string, unknown> | undefined,
        streaming: boolean
    ): AsyncGenerator<types.StreamPart, Turn> {
        const tools = params.tools?.map((tool) => ({
            type: "function",
            function: {
                name: tool.name,
                ...(tool.description ? { description: tool.description } : {}),
                parameters: (tool.parameters ? jsonSchemaOf(tool.parameters) : undefined) ?? {
                    type: "object",
                    properties: {}
                }
            }
        }));
        const choice = params.toolChoice;
        const body = {
            model,
            messages,
            ...(tools && tools.length > 0 ? { tools } : {}),
            ...(choice
                ? { tool_choice: typeof choice === "string" ? choice : { type: "function", function: { name: choice.name } } }
                : {}),
            ...(json ? { response_format: { type: "json_schema", json_schema: { name: "answer", schema: json } } } : {}),
            ...(params.maxTokens === undefined ? {} : { max_tokens: params.maxTokens }),
            ...(params.temperature === undefined ? {} : { temperature: params.temperature }),
            ...(params.topP === undefined ? {} : { top_p: params.topP }),
            ...(params.stop === undefined ? {} : { stop: params.stop }),
            ...(params.reasoningEffort === undefined ? {} : { reasoning_effort: params.reasoningEffort }),
            ...this.#tagged(params),
            ...(streaming ? { stream: true, stream_options: { include_usage: true } } : {})
        };
        const request = { body, signal: params.signal, timeoutMs: params.timeoutMs };

        if (!streaming) {
            const { data, headers } = await this.#transport.json<WireCompletion>("chat/completions", request);
            const first = data.choices?.[0];
            if (!first?.message) throw new PolarUnavailableError("Polaris answered without a message.");
            return {
                ...routeOf(headers, data.model),
                text: first.message.content ?? "",
                reasoning: first.message.reasoning_content ?? "",
                finishReason: first.finish_reason ?? "stop",
                calls: (first.message.tool_calls ?? []).map((call) =>
                    toolCallOf(call.id ?? "", call.function?.name ?? "", call.function?.arguments ?? "")
                ),
                usage: usageOf(data.usage)
            };
        }

        const opened = await this.#transport.open("chat/completions", request);
        let text = "";
        let reasoning = "";
        let finishReason = "";
        let echoed: string | undefined;
        let usage: types.Usage | undefined;
        let ended = false;
        const calls: { id: string; name: string; arguments: string; }[] = [];
        try {
            if (!opened.response.body) throw new PolarUnavailableError("Polaris answered with an empty stream.");
            for await (const message of readSse(opened.response.body, undefined, opened.touch)) {
                if (message.data === "[DONE]") {
                    ended = true;
                    break;
                }
                let chunk: WireCompletion;
                try {
                    chunk = JSON.parse(message.data) as WireCompletion;
                } catch {
                    continue;
                }
                if (chunk.error) {
                    throw errorFor(chunk.error.message ?? "The model could not answer.", {
                        type: chunk.error.type ?? "api_error",
                        ...(chunk.error.code ? { code: chunk.error.code } : {})
                    });
                }
                echoed ??= chunk.model;
                usage = usageOf(chunk.usage) ?? usage;
                const first = chunk.choices?.[0];
                if (!first) continue;
                const delta = first.delta;
                if (delta?.reasoning_content) {
                    reasoning += delta.reasoning_content;
                    yield { type: "reasoning", text: delta.reasoning_content };
                }
                if (delta?.content) {
                    text += delta.content;
                    yield { type: "text", text: delta.content };
                }
                for (const call of delta?.tool_calls ?? []) {
                    const entry = (calls[call.index ?? 0] ??= { id: "", name: "", arguments: "" });
                    entry.id ||= call.id ?? "";
                    entry.name ||= call.function?.name ?? "";
                    entry.arguments += call.function?.arguments ?? "";
                }
                if (first.finish_reason) finishReason = first.finish_reason;
            }
        } catch (caught) {
            throw opened.failure(caught);
        } finally {
            opened.release();
        }
        if (!ended && !finishReason) throw new PolarUnavailableError("The answer stopped before it was complete.");
        const made = calls.filter(Boolean).map((call) => toolCallOf(call.id, call.name, call.arguments));
        for (const call of made) yield { type: "tool-call", call };
        return {
            ...routeOf(opened.response.headers, echoed),
            text,
            reasoning,
            finishReason: finishReason || "stop",
            calls: made,
            usage
        };
    }

    #tagged(options: types.CallOptions): { metadata?: Record<string, string>; } {
        const tags = { ...this.#tags, ...options.tags };
        return Object.keys(tags).length > 0 ? { metadata: tags } : {};
    }

    async models(options: types.CallOptions = {}): Promise<Model[]> {
        const { data } = await this.#transport.json<{ data?: { id: string; owned_by?: string; display_name?: string; }[]; }>(
            "models",
            { method: "GET", signal: options.signal, timeoutMs: options.timeoutMs }
        );
        return (data.data ?? []).map((entry) => ({
            id: entry.id,
            name: entry.display_name ?? entry.id,
            ownedBy: entry.owned_by ?? ""
        }));
    }

    /**
     * One vector per input. Vectors of different models cannot be compared, so
     * name the model for anything you keep. With none named, a server that
     * cannot choose one is asked for `text-embedding-3-small`.
     */
    async embed(input: string | string[], options: types.CallOptions & { model?: string; dimensions?: number; } = {}) {
        const ask = (model: string) =>
            this.#transport.json<{ model?: string; data: { index: number; embedding: number[]; }[]; usage?: WireUsage; }>(
                "embeddings",
                {
                    body: {
                        model,
                        input,
                        ...(options.dimensions === undefined ? {} : { dimensions: options.dimensions }),
                        ...this.#tagged(options)
                    },
                    signal: options.signal,
                    timeoutMs: options.timeoutMs
                }
            );
        let answer;
        try {
            answer = await ask(options.model ?? AUTO);
        } catch (error) {
            if (options.model !== undefined || !(error instanceof PolarNotFoundError)) throw error;
            answer = await ask("text-embedding-3-small");
        }
        const { data, headers } = answer;
        const route = routeOf(headers, data.model);
        return {
            ...route,
            model: headers.get("x-polar-embedding-family") ?? route.model,
            embeddings: [...data.data].sort((a, b) => a.index - b.index).map((entry) => entry.embedding),
            usage: usageOf(data.usage)
        };
    }

    async image(prompt: string, options: types.CallOptions & { model?: string; count?: number; size?: `${number}x${number}`; } = {}) {
        const { data, headers } = await this.#transport.json<{ data: { b64_json: string; }[]; }>("images/generations", {
            body: {
                prompt,
                response_format: "b64_json",
                ...(options.model && options.model !== AUTO ? { model: options.model } : {}),
                ...(options.count === undefined ? {} : { n: options.count }),
                ...(options.size === undefined ? {} : { size: options.size }),
                ...this.#tagged(options)
            },
            signal: options.signal,
            timeoutMs: options.timeoutMs
        });
        return {
            ...routeOf(headers, options.model),
            images: data.data.map((entry) => {
                const bytes = decodeBase64(entry.b64_json);
                const found = IMAGE_MAGIC.find(([, magic]) => magic.every((byte, at) => bytes[at] === byte));
                return { base64: entry.b64_json, bytes, mediaType: found?.[0] ?? "image/png" };
            })
        };
    }

    async speech(
        input: string,
        options: types.CallOptions & { model?: string; voice?: string; format?: string; speed?: number; instructions?: string; } = {}
    ) {
        const { data, headers } = await this.#transport.bytes("audio/speech", {
            body: {
                input,
                ...(options.model && options.model !== AUTO ? { model: options.model } : {}),
                ...(options.voice === undefined ? {} : { voice: options.voice }),
                ...(options.format === undefined ? {} : { response_format: options.format }),
                ...(options.speed === undefined ? {} : { speed: options.speed }),
                ...(options.instructions === undefined ? {} : { instructions: options.instructions })
            },
            signal: options.signal,
            timeoutMs: options.timeoutMs
        });
        return {
            ...routeOf(headers, options.model),
            audio: data,
            mediaType: headers.get("content-type") ?? "application/octet-stream"
        };
    }

    async transcribe(
        audio: Blob | Uint8Array,
        options: types.CallOptions & { model?: string; filename?: string; mediaType?: string; } = {}
    ) {
        const form = new FormData();
        const blob =
            audio instanceof Blob
                ? audio
                : new Blob([new Uint8Array(audio)], { type: options.mediaType ?? "application/octet-stream" });
        form.set("file", blob, options.filename ?? "audio.mp3");
        form.set("response_format", "verbose_json");
        if (options.model && options.model !== AUTO) form.set("model", options.model);
        const { data, headers } = await this.#transport.json<{
            text: string;
            language: string | null;
            duration: number | null;
            segments?: { start: number; end: number; text: string; }[];
        }>("audio/transcriptions", { body: form, signal: options.signal, timeoutMs: options.timeoutMs });
        return {
            ...routeOf(headers, options.model),
            text: data.text,
            language: data.language ?? undefined,
            duration: data.duration ?? undefined,
            segments: data.segments ?? []
        };
    }
}

/** A tool's answer as the model reads it; what went wrong is told to the model too. */
async function runTool(tools: types.Tool[], call: types.ToolCall, signal: AbortSignal | undefined): Promise<string> {
    const tool = tools.find((entry) => entry.name === call.name);
    if (!tool?.run) return `Error: there is no tool named ${call.name}.`;
    if (call.args === undefined) return "Error: the arguments are not valid JSON.";
    let args: unknown = call.args;
    if (tool.parameters) {
        const checked = await check(tool.parameters, args);
        if (!checked.ok) return `Error: invalid arguments: ${checked.issues.join("; ")}`;
        args = checked.value;
    }
    try {
        const result = await tool.run(args, { signal });
        return typeof result === "string" ? result : (JSON.stringify(result) ?? "null");
    } catch (error) {
        if (signal?.aborted) throw signal.reason;
        if (error instanceof PolarError) throw error;
        return `Error: ${error instanceof Error ? error.message : "the tool failed"}`;
    }
}
