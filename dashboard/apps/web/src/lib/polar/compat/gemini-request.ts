/**
 * The Gemini API's `generateContent` request
 * (ai.google.dev/api/generate-content), read and turned into AI SDK
 * messages, tools and options, for Gemini CLI and any client built on
 * Google's SDKs: `contents` with text, `inlineData`, `fileData`, `thought`
 * parts, `functionCall` and `functionResponse`; `systemInstruction`;
 * `tools[].functionDeclarations` (OpenAPI-style `parameters` or
 * `parametersJsonSchema`); `toolConfig.functionCallingConfig`; and
 * `generationConfig` with `thinkingConfig`.
 *
 * Gemini names a call's result by the function's name and, on newer models,
 * an id. A call that came without an id is given one here, and a result
 * without one is matched to the oldest unanswered call of that name, so the
 * provider behind the gateway always sees paired calls.
 *
 * Pure.
 */

import { z } from "zod";
import { jsonSchema, tool, type ModelMessage, type ToolSet } from "ai";
import type { SdkReasoning } from "@/lib/polar/routing";
import { effortForBudget, type SdkToolChoice } from "@/lib/polar/compat/anthropic-request";

const part = z
    .object({
        text: z.string().optional(),
        thought: z.boolean().optional(),
        thoughtSignature: z.string().optional(),
        inlineData: z.object({ mimeType: z.string(), data: z.string() }).passthrough().optional(),
        fileData: z.object({ mimeType: z.string().optional(), fileUri: z.string() }).passthrough().optional(),
        functionCall: z
            .object({ name: z.string().min(1).max(200), args: z.record(z.unknown()).optional(), id: z.string().optional() })
            .passthrough()
            .optional(),
        functionResponse: z
            .object({ name: z.string().min(1).max(200), response: z.unknown().optional(), id: z.string().optional() })
            .passthrough()
            .optional()
    })
    .passthrough();
export type GeminiPart = z.infer<typeof part>;

const content = z.object({ role: z.string().optional(), parts: z.array(part).max(10_000).default([]) }).passthrough();
export type GeminiContent = z.infer<typeof content>;

const declaration = z
    .object({
        name: z.string().min(1).max(200),
        description: z.string().optional(),
        parameters: z.record(z.unknown()).optional(),
        parametersJsonSchema: z.record(z.unknown()).optional()
    })
    .passthrough();

export const geminiRequestSchema = z
    .object({
        contents: z.array(content).max(10_000).default([]),
        systemInstruction: z.union([z.string(), content]).optional(),
        tools: z
            .array(z.object({ functionDeclarations: z.array(declaration).max(1000).optional() }).passthrough())
            .max(100)
            .optional(),
        toolConfig: z
            .object({
                functionCallingConfig: z
                    .object({
                        mode: z.string().optional(),
                        allowedFunctionNames: z.array(z.string()).max(1000).optional()
                    })
                    .passthrough()
                    .optional()
            })
            .passthrough()
            .optional(),
        generationConfig: z
            .object({
                temperature: z.number().min(0).max(2).optional(),
                topP: z.number().min(0).max(1).optional(),
                topK: z.number().int().positive().optional(),
                maxOutputTokens: z.number().int().positive().optional(),
                stopSequences: z.array(z.string()).max(16).optional(),
                candidateCount: z.literal(1).optional(),
                seed: z.number().int().optional(),
                presencePenalty: z.number().optional(),
                frequencyPenalty: z.number().optional(),
                responseMimeType: z.string().optional(),
                responseSchema: z.record(z.unknown()).optional(),
                responseJsonSchema: z.record(z.unknown()).optional(),
                thinkingConfig: z
                    .object({
                        thinkingBudget: z.number().int().optional(),
                        thinkingLevel: z.string().optional(),
                        includeThoughts: z.boolean().optional()
                    })
                    .passthrough()
                    .optional()
            })
            .passthrough()
            .optional()
    })
    .passthrough();
export type GeminiRequest = z.infer<typeof geminiRequestSchema>;

/** A Gemini (OpenAPI 3.0 subset) schema as JSON Schema: types in lower case,
 *  `nullable` as a union with null, Gemini's ordering hint dropped. */
export function geminiSchemaToJson(schema: unknown, depth = 0): unknown {
    if (depth > 32 || schema === null || typeof schema !== "object") return schema;
    if (Array.isArray(schema)) return schema.map((entry) => geminiSchemaToJson(entry, depth + 1));
    const out: Record<string, unknown> = {};
    const source = schema as Record<string, unknown>;
    for (const [key, value] of Object.entries(source)) {
        if (key === "propertyOrdering" || key === "nullable") continue;
        if (key === "type" && typeof value === "string") out.type = value.toLowerCase();
        else if (key === "properties" && value && typeof value === "object") {
            out.properties = Object.fromEntries(
                Object.entries(value as Record<string, unknown>).map(([name, entry]) => [name, geminiSchemaToJson(entry, depth + 1)])
            );
        } else out[key] = geminiSchemaToJson(value, depth + 1);
    }
    if (source.nullable === true && typeof out.type === "string") out.type = [out.type, "null"];
    return out;
}

type UserPart = Exclude<Extract<ModelMessage, { role: "user" }>["content"], string>[number];
type AssistantPart = Exclude<Extract<ModelMessage, { role: "assistant" }>["content"], string>[number];
type ToolPart = Extract<ModelMessage, { role: "tool" }>["content"][number];

function mediaPart(entry: GeminiPart): UserPart | null {
    if (entry.inlineData) {
        const { mimeType, data } = entry.inlineData;
        return mimeType.startsWith("image/")
            ? { type: "image", image: data, mediaType: mimeType }
            : { type: "file", data, mediaType: mimeType };
    }
    if (entry.fileData) {
        let url: URL;
        try {
            url = new URL(entry.fileData.fileUri);
        } catch {
            return { type: "text", text: entry.fileData.fileUri };
        }
        return { type: "file", data: url, mediaType: entry.fileData.mimeType ?? "application/octet-stream" };
    }
    return null;
}

/** A function's answer as a tool output: JSON as JSON, text as text. */
type ToolOutput = Extract<ToolPart, { type: "tool-result" }>["output"];
function toolOutput(response: unknown): ToolOutput {
    if (typeof response === "string") return { type: "text", value: response };
    return { type: "json", value: (response ?? {}) as Extract<ToolOutput, { type: "json" }>["value"] };
}

/** The conversation as AI SDK messages, calls and results paired by id. */
export function geminiToModelMessages(request: Pick<GeminiRequest, "contents" | "systemInstruction">): ModelMessage[] {
    const out: ModelMessage[] = [];
    const system =
        typeof request.systemInstruction === "string"
            ? request.systemInstruction
            : (request.systemInstruction?.parts ?? [])
                  .map((entry) => entry.text ?? "")
                  .filter(Boolean)
                  .join("\n");
    if (system) out.push({ role: "system", content: system });
    // Calls not yet answered, by function name, oldest first.
    const pending = new Map<string, string[]>();
    let made = 0;
    for (const turn of request.contents) {
        const role = turn.role === "model" ? "assistant" : turn.role === "function" || turn.role === "tool" ? "tool" : "user";
        if (role === "assistant") {
            const parts: AssistantPart[] = [];
            for (const entry of turn.parts) {
                if (entry.functionCall) {
                    const id = entry.functionCall.id || `call_${(made += 1)}`;
                    pending.set(entry.functionCall.name, [...(pending.get(entry.functionCall.name) ?? []), id]);
                    parts.push({
                        type: "tool-call",
                        toolCallId: id,
                        toolName: entry.functionCall.name,
                        input: entry.functionCall.args ?? {}
                    });
                } else if (typeof entry.text === "string" && entry.text) {
                    parts.push(entry.thought ? { type: "reasoning", text: entry.text } : { type: "text", text: entry.text });
                }
            }
            if (parts.length > 0) out.push({ role: "assistant", content: parts });
            continue;
        }
        const results: ToolPart[] = [];
        const said: UserPart[] = [];
        for (const entry of turn.parts) {
            if (entry.functionResponse) {
                const name = entry.functionResponse.name;
                const queue = pending.get(name) ?? [];
                const id = entry.functionResponse.id || queue[0] || `call_${(made += 1)}`;
                pending.set(
                    name,
                    queue.filter((waiting) => waiting !== id)
                );
                results.push({ type: "tool-result", toolCallId: id, toolName: name, output: toolOutput(entry.functionResponse.response) });
                continue;
            }
            const media = mediaPart(entry);
            if (media) said.push(media);
            else if (typeof entry.text === "string" && entry.text && !entry.thought) said.push({ type: "text", text: entry.text });
        }
        if (results.length > 0) {
            const last = out.at(-1);
            if (last?.role === "tool") last.content.push(...results);
            else out.push({ role: "tool", content: results });
        }
        if (said.length > 0) out.push({ role: "user", content: said });
    }
    return out;
}

export function geminiToolsOf(tools: GeminiRequest["tools"]): ToolSet | undefined {
    const declarations = (tools ?? []).flatMap((entry) => entry.functionDeclarations ?? []);
    if (declarations.length === 0) return undefined;
    const set: ToolSet = {};
    for (const declaration of declarations) {
        const schema =
            declaration.parametersJsonSchema ??
            (declaration.parameters ? geminiSchemaToJson(declaration.parameters) : { type: "object", properties: {} });
        set[declaration.name] = tool({ description: declaration.description, inputSchema: jsonSchema(schema as never) });
    }
    return set;
}

export function geminiToolChoiceOf(config: GeminiRequest["toolConfig"]): SdkToolChoice | undefined {
    const calling = config?.functionCallingConfig;
    const mode = calling?.mode?.toUpperCase();
    if (!mode) return undefined;
    if (mode === "NONE") return "none";
    if (mode === "ANY") {
        const allowed = calling?.allowedFunctionNames ?? [];
        return allowed.length === 1 ? { type: "tool", toolName: allowed[0]! } : "required";
    }
    return "auto";
}

/** The effort `thinkingConfig` asks for; undefined for the provider's default. */
export function geminiReasoning(config: GeminiRequest["generationConfig"]): SdkReasoning | undefined {
    const thinking = config?.thinkingConfig;
    if (!thinking) return undefined;
    const level = thinking.thinkingLevel?.trim().toLowerCase();
    if (level === "minimal" || level === "low") return "low";
    if (level === "medium") return "medium";
    if (level === "high") return "high";
    const budget = thinking.thinkingBudget;
    if (budget === undefined || budget < 0) return undefined;
    return budget === 0 ? "none" : effortForBudget(budget);
}

/** What a JSON answer was asked to look like, said to the model: no provider
 *  behind the gateway is guaranteed to enforce Gemini's own field. */
export function responseFormatMessage(config: GeminiRequest["generationConfig"]): ModelMessage | null {
    if (config?.responseMimeType !== "application/json") return null;
    const schema = config.responseJsonSchema ?? (config.responseSchema ? geminiSchemaToJson(config.responseSchema) : null);
    // i18n-ignore: read by the model, never shown.
    const text = schema
        ? `Answer with JSON only, matching this JSON Schema:\n${JSON.stringify(schema)}`
        : "Answer with JSON only.";
    return { role: "system", content: text };
}
