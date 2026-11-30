/**
 * Ollama's API as Polar answers it (github.com/ollama/ollama, docs/api.md):
 * the requests of `/api/chat`, `/api/generate`, `/api/show`, `/api/embed` and
 * `/api/embeddings` read into AI SDK messages and options, and the answers
 * written back as Ollama writes them - one JSON object per line (NDJSON)
 * while streaming, which is Ollama's default, and the same objects folded
 * into one when `stream` is false.
 *
 * Ollama names a tool result by the tool's name; a call that came without an
 * id is given one and a result is matched to the oldest unanswered call of
 * its name, as on the Gemini wire.
 *
 * Pure.
 */

import { z } from "zod";
import { jsonSchema, tool, type FinishReason, type LanguageModelUsage, type ModelMessage, type TextStreamPart, type ToolSet } from "ai";
import type { SdkReasoning } from "@/lib/polar/routing";
import { ERROR_STATUS, type CompatError } from "@/lib/polar/compat/errors";
import { EFFORTS } from "@/lib/polar/compat/anthropic-request";

/** The version this emulation reports: an Ollama whose API it follows. */
export const OLLAMA_VERSION = "0.12.6";

const options = z
    .object({
        temperature: z.number().min(0).max(2).optional(),
        top_p: z.number().min(0).max(1).optional(),
        top_k: z.number().int().positive().optional(),
        num_predict: z.number().int().optional(),
        stop: z.union([z.string(), z.array(z.string()).max(16)]).optional(),
        seed: z.number().int().optional(),
        presence_penalty: z.number().optional(),
        frequency_penalty: z.number().optional()
    })
    .passthrough()
    .optional();

const think = z.union([z.boolean(), z.enum(["low", "medium", "high"])]).optional();
const format = z.union([z.literal("json"), z.literal(""), z.record(z.unknown())]).optional();

const toolCall = z
    .object({
        id: z.string().optional(),
        function: z.object({ name: z.string().min(1).max(200), arguments: z.unknown().optional() }).passthrough()
    })
    .passthrough();

const message = z
    .object({
        role: z.enum(["system", "user", "assistant", "tool"]),
        content: z.string().default(""),
        images: z.array(z.string()).max(32).optional(),
        thinking: z.string().optional(),
        tool_calls: z.array(toolCall).max(256).optional(),
        tool_name: z.string().optional(),
        tool_call_id: z.string().optional()
    })
    .passthrough();
export type OllamaMessage = z.infer<typeof message>;

const toolDefinition = z
    .object({
        type: z.literal("function").default("function"),
        function: z
            .object({ name: z.string().min(1).max(200), description: z.string().optional(), parameters: z.record(z.unknown()).optional() })
            .passthrough()
    })
    .passthrough();

const modelId = z.string().trim().min(1).max(300);

export const ollamaChatSchema = z
    .object({
        model: modelId,
        messages: z.array(message).max(10_000).default([]),
        tools: z.array(toolDefinition).max(1000).optional(),
        format,
        options,
        stream: z.boolean().optional(),
        think,
        keep_alive: z.unknown().optional()
    })
    .passthrough();
export type OllamaChatRequest = z.infer<typeof ollamaChatSchema>;

export const ollamaGenerateSchema = z
    .object({
        model: modelId,
        prompt: z.string().default(""),
        suffix: z.string().optional(),
        system: z.string().optional(),
        images: z.array(z.string()).max(32).optional(),
        format,
        options,
        stream: z.boolean().optional(),
        think,
        raw: z.boolean().optional(),
        keep_alive: z.unknown().optional()
    })
    .passthrough();
export type OllamaGenerateRequest = z.infer<typeof ollamaGenerateSchema>;

export const ollamaShowSchema = z.object({ model: modelId.optional(), name: modelId.optional() }).passthrough();

export const ollamaEmbedSchema = z
    .object({
        model: modelId,
        input: z.union([z.string(), z.array(z.string()).min(1).max(2048)]),
        dimensions: z.number().int().min(1).max(8192).optional(),
        truncate: z.boolean().optional(),
        keep_alive: z.unknown().optional()
    })
    .passthrough();

export const ollamaEmbeddingsSchema = z.object({ model: modelId, prompt: z.string() }).passthrough();

/** A model name without the tag an Ollama client adds by habit. Pure. */
export function ollamaModelId(name: string): string {
    return name.trim().replace(/:latest$/, "");
}

/** The effort `think` asks for; undefined for the provider's default. */
export function ollamaReasoning(value: OllamaChatRequest["think"]): SdkReasoning | undefined {
    if (value === false) return "none";
    if (typeof value === "string") return EFFORTS[value];
    return undefined;
}

/** `format` said to the model: a JSON answer, or one matching a schema. */
export function formatMessage(value: OllamaChatRequest["format"]): ModelMessage | null {
    if (!value) return null;
    // i18n-ignore: read by the model, never shown.
    const text =
        value === "json"
            ? "Answer with JSON only."
            : `Answer with JSON only, matching this JSON Schema:\n${JSON.stringify(value)}`;
    return { role: "system", content: text };
}

type UserPart = Exclude<Extract<ModelMessage, { role: "user" }>["content"], string>[number];
type AssistantPart = Exclude<Extract<ModelMessage, { role: "assistant" }>["content"], string>[number];

/** Base64 images as image parts; Ollama sends no media type, so it is read
 *  from the bytes' first characters (PNG, JPEG, GIF, WebP), PNG otherwise. */
export function imageParts(images: readonly string[] | undefined): UserPart[] {
    return (images ?? []).map((data) => {
        const mediaType = data.startsWith("/9j/")
            ? "image/jpeg"
            : data.startsWith("R0lGOD")
              ? "image/gif"
              : data.startsWith("UklGR")
                ? "image/webp"
                : "image/png";
        return { type: "image", image: data, mediaType };
    });
}

function argumentsOf(value: unknown): unknown {
    if (typeof value !== "string") return value ?? {};
    try {
        return JSON.parse(value);
    } catch {
        return value;
    }
}

/** The chat as AI SDK messages. */
export function ollamaToModelMessages(messages: readonly OllamaMessage[]): ModelMessage[] {
    const out: ModelMessage[] = [];
    const pending = new Map<string, string[]>();
    let made = 0;
    for (const entry of messages) {
        switch (entry.role) {
            case "system":
                if (entry.content) out.push({ role: "system", content: entry.content });
                break;
            case "user": {
                const images = imageParts(entry.images);
                out.push({
                    role: "user",
                    content: images.length > 0 ? [{ type: "text", text: entry.content }, ...images] : entry.content
                });
                break;
            }
            case "assistant": {
                const parts: AssistantPart[] = [];
                if (entry.thinking) parts.push({ type: "reasoning", text: entry.thinking });
                if (entry.content) parts.push({ type: "text", text: entry.content });
                for (const call of entry.tool_calls ?? []) {
                    const id = call.id || `call_${(made += 1)}`;
                    pending.set(call.function.name, [...(pending.get(call.function.name) ?? []), id]);
                    parts.push({ type: "tool-call", toolCallId: id, toolName: call.function.name, input: argumentsOf(call.function.arguments) });
                }
                if (parts.length > 0) out.push({ role: "assistant", content: parts });
                break;
            }
            case "tool": {
                const name = entry.tool_name ?? "";
                const queue = pending.get(name) ?? [];
                // A result naming no tool answers the oldest call still open.
                const fallback = name ? undefined : [...pending.entries()].find(([, ids]) => ids.length > 0);
                const id = entry.tool_call_id || queue[0] || fallback?.[1][0] || `call_${(made += 1)}`;
                const toolName = name || fallback?.[0] || "unknown";
                pending.set(toolName, (pending.get(toolName) ?? []).filter((waiting) => waiting !== id));
                const result = {
                    type: "tool-result" as const,
                    toolCallId: id,
                    toolName,
                    output: { type: "text" as const, value: entry.content }
                };
                const last = out.at(-1);
                if (last?.role === "tool") last.content.push(result);
                else out.push({ role: "tool", content: [result] });
                break;
            }
        }
    }
    return out;
}

export function ollamaToolsOf(tools: OllamaChatRequest["tools"]): ToolSet | undefined {
    if (!tools || tools.length === 0) return undefined;
    const set: ToolSet = {};
    for (const definition of tools) {
        set[definition.function.name] = tool({
            description: definition.function.description,
            inputSchema: jsonSchema((definition.function.parameters ?? { type: "object", properties: {} }) as never)
        });
    }
    return set;
}

/** What a request's options become on a call. Pure. */
export function ollamaOptions(value: OllamaChatRequest["options"]) {
    const predict = value?.num_predict;
    return {
        temperature: value?.temperature,
        topP: value?.top_p,
        topK: value?.top_k,
        // -1 (no limit) and -2 (fill the context) leave the length to the model.
        maxOutputTokens: predict !== undefined && predict > 0 ? predict : undefined,
        stopSequences: value?.stop === undefined ? undefined : typeof value.stop === "string" ? [value.stop] : value.stop,
        seed: value?.seed,
        presencePenalty: value?.presence_penalty,
        frequencyPenalty: value?.frequency_penalty
    };
}

/** Ollama's error body and the status it goes with. */
export function ollamaErrorResponse(error: CompatError): Response {
    const status = ERROR_STATUS[error.type] === 529 ? 503 : ERROR_STATUS[error.type];
    const headers: Record<string, string> = {};
    if (error.retryAfter !== undefined) headers["retry-after"] = String(error.retryAfter);
    return Response.json({ error: error.message }, { status, headers });
}

export type OllamaLine = Record<string, unknown>;

export function ndjsonLine(line: OllamaLine): string {
    return `${JSON.stringify(line)}\n`;
}

const NANOS_PER_MS = 1_000_000;

/** The answer's lines for `/api/chat` or `/api/generate`. */
export class OllamaWriter {
    private readonly startedAt = Date.now();
    private firstAt: number | null = null;
    private done = false;
    private calls = 0;

    constructor(
        private readonly options: {
            model: string;
            kind: "chat" | "generate";
            inputTokens: number;
            thinking: boolean;
        }
    ) {}

    private line(fields: { content?: string; thinking?: string; toolCalls?: unknown[] }, done = false): OllamaLine {
        const base: OllamaLine = { model: this.options.model, created_at: new Date().toISOString() };
        if (this.options.kind === "chat") {
            const message: Record<string, unknown> = { role: "assistant", content: fields.content ?? "" };
            if (fields.thinking) message.thinking = fields.thinking;
            if (fields.toolCalls) message.tool_calls = fields.toolCalls;
            base.message = message;
        } else {
            base.response = fields.content ?? "";
            if (fields.thinking) base.thinking = fields.thinking;
        }
        base.done = done;
        return base;
    }

    private spoke() {
        this.firstAt ??= Date.now();
    }

    start(): OllamaLine[] {
        return [];
    }

    part(part: TextStreamPart<ToolSet>): OllamaLine[] {
        if (this.done) return [];
        switch (part.type) {
            case "text-delta":
                if (!part.text) return [];
                this.spoke();
                return [this.line({ content: part.text })];
            case "reasoning-delta":
                if (!part.text || !this.options.thinking) return [];
                this.spoke();
                return [this.line({ thinking: part.text })];
            case "tool-call":
                if (part.providerExecuted || this.options.kind !== "chat") return [];
                this.spoke();
                return [
                    this.line({
                        toolCalls: [
                            { id: part.toolCallId, function: { index: this.calls++, name: part.toolName, arguments: part.input ?? {} } }
                        ]
                    })
                ];
            default:
                return [];
        }
    }

    finish(input: { finishReason: FinishReason | undefined; usage: Partial<LanguageModelUsage> | undefined }): OllamaLine[] {
        if (this.done) return [];
        this.done = true;
        const now = Date.now();
        const first = this.firstAt ?? now;
        const line = this.line({}, true);
        line.done_reason = input.finishReason === "length" ? "length" : "stop";
        line.total_duration = (now - this.startedAt) * NANOS_PER_MS;
        line.load_duration = 0;
        line.prompt_eval_count = input.usage?.inputTokens ?? this.options.inputTokens;
        line.prompt_eval_duration = (first - this.startedAt) * NANOS_PER_MS;
        line.eval_count = input.usage?.outputTokens ?? 0;
        line.eval_duration = (now - first) * NANOS_PER_MS;
        return [line];
    }

    error(error: CompatError): OllamaLine[] {
        if (this.done) return [];
        this.done = true;
        return [{ error: error.message }];
    }
}

/** The lines folded into the one object a non-streamed answer is. Pure. */
export function aggregateOllama(lines: readonly OllamaLine[], kind: "chat" | "generate"): OllamaLine {
    let content = "";
    let thinking = "";
    const calls: unknown[] = [];
    let last: OllamaLine | null = null;
    for (const line of lines) {
        if ("error" in line) return line;
        last = line;
        if (kind === "chat") {
            const message = line.message as { content?: string; thinking?: string; tool_calls?: unknown[] };
            content += message.content ?? "";
            thinking += message.thinking ?? "";
            calls.push(...(message.tool_calls ?? []));
        } else {
            content += String(line.response ?? "");
            thinking += String(line.thinking ?? "");
        }
    }
    const out: OllamaLine = { ...(last ?? {}) };
    if (kind === "chat") {
        const message: Record<string, unknown> = { role: "assistant", content };
        if (thinking) message.thinking = thinking;
        if (calls.length > 0) message.tool_calls = calls;
        out.message = message;
    } else {
        out.response = content;
        if (thinking) out.thinking = thinking;
    }
    return out;
}
