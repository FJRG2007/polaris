/**
 * A JSON answer asked for through a wire's own field (`response_format` on chat
 * completions, `text.format` on responses, `responseMimeType` on Gemini), said
 * to the model: the call may land on any provider, and not one of those fields
 * is enforced by all of them.
 *
 * Pure.
 */

import { z } from "zod";
import type { ModelMessage } from "ai";

/** Longest schema passed on, in characters. */
const SCHEMA_MAX = 200_000;

export function jsonAnswerMessage(schema: unknown): ModelMessage {
    // i18n-ignore: read by the model, never shown.
    const text = schema
        ? `Answer with JSON only, with no code fence, matching this JSON Schema:\n${JSON.stringify(schema)}`
        : "Answer with JSON only, with no code fence.";
    return { role: "system", content: text };
}

const jsonSchema = z
    .record(z.unknown())
    .refine((value) => JSON.stringify(value).length <= SCHEMA_MAX, "The schema is too long.");

const named = z.object({ name: z.string().max(200).optional(), schema: jsonSchema }).passthrough();

/** `response_format` of a chat completion. */
export const chatFormatSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("text") }).passthrough(),
    z.object({ type: z.literal("json_object") }).passthrough(),
    z.object({ type: z.literal("json_schema"), json_schema: named }).passthrough()
]);

/** `text` of a response: its `format` holds the schema itself. */
export const responsesTextSchema = z
    .object({
        format: z
            .discriminatedUnion("type", [
                z.object({ type: z.literal("text") }).passthrough(),
                z.object({ type: z.literal("json_object") }).passthrough(),
                named.extend({ type: z.literal("json_schema") })
            ])
            .nullish()
    })
    .passthrough();

/** The messages with what the answer must look like said first. */
export function withChatFormat(
    format: z.infer<typeof chatFormatSchema> | null | undefined,
    messages: ModelMessage[]
): ModelMessage[] {
    if (!format || format.type === "text") return messages;
    const schema = format.type === "json_schema" ? format.json_schema.schema : null;
    return [jsonAnswerMessage(schema), ...messages];
}

export function withResponsesFormat(
    text: z.infer<typeof responsesTextSchema> | null | undefined,
    messages: ModelMessage[]
): ModelMessage[] {
    const format = text?.format;
    if (!format || format.type === "text") return messages;
    return [jsonAnswerMessage(format.type === "json_schema" ? format.schema : null), ...messages];
}
