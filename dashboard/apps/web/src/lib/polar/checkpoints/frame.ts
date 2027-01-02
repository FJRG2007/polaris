/**
 * What an external check is told about a call. The shape is the one security
 * services already read for hosted assistants (typed frames with a transcript
 * of content blocks), so a connector written for those works here too. Pure.
 */

import type { LanguageModelV4Prompt } from "@ai-sdk/provider";
import type { CheckPhase } from "@/lib/polar/checkpoints/schema";

export type Block = Record<string, unknown>;
export interface FrameMessage {
    role: "user" | "assistant";
    content: Block[];
}

export interface Actor {
    id: string;
    name?: string;
    email_address?: string;
    groups?: string[];
}

export interface FrameFacts {
    requestId: string;
    /** The organization the check belongs to, or "polaris" for everyone's. */
    tenant: string;
    actor: Actor | null;
    surface: string;
    provider: string;
    model: string;
}

type Part = Record<string, unknown>;
const TEXTUAL = /^text\/|[/+](json|xml|yaml|csv|x-sh|javascript|typescript|sql)\b/i;

/** A file by its name, type and size, with its content when that is text. */
function attachment(part: Part): Block {
    const data = part.data as { type?: string; data?: Uint8Array | string; text?: string } | undefined;
    const mediaType = String(part.mediaType ?? "");
    let bytes: Buffer | null = null;
    if (data?.type === "text") bytes = Buffer.from(data.text ?? "", "utf8");
    if (data?.type === "data") {
        bytes = typeof data.data === "string" ? Buffer.from(data.data, "base64") : Buffer.from(data.data ?? []);
    }
    const readable = data?.type === "text" || TEXTUAL.test(mediaType);
    return {
        type: "attachment",
        file_name: String(part.filename ?? ""),
        media_type: mediaType,
        size_bytes: bytes?.length ?? null,
        text: bytes && readable ? bytes.toString("utf8") : null
    };
}

/** A tool's result as text. What is not text in it is named, not sent. */
function resultText(output: { value?: unknown } | undefined): string {
    const value = output?.value;
    if (typeof value === "string") return value;
    if (!Array.isArray(value)) return JSON.stringify(value ?? null);
    return value
        .map((item: { type?: string; text?: string } | null) =>
            item?.type === undefined ? JSON.stringify(item) : item.type === "text" ? (item.text ?? "") : `[${item.type}]`
        )
        .join("\n");
}

/** The transcript. The system prompt and the model's reasoning stay out. */
export function transcript(prompt: LanguageModelV4Prompt): FrameMessage[] {
    const out: FrameMessage[] = [];
    for (const message of prompt) {
        if (message.role === "system") continue;
        const content: Block[] = [];
        for (const part of message.content as unknown as Part[]) {
            if (part.type === "text") content.push({ type: "text", text: String(part.text) });
            if (part.type === "file") content.push(attachment(part));
            if (part.type === "tool-call") {
                content.push({ type: "tool_use", id: part.toolCallId, name: part.toolName, input: part.input ?? {} });
            }
            if (part.type === "tool-result") {
                const text = resultText(part.output as { value?: unknown });
                content.push({ type: "tool_result", tool_use_id: part.toolCallId, content: text });
            }
        }
        if (content.length) out.push({ role: message.role === "assistant" ? "assistant" : "user", content });
    }
    return out;
}

export function frameBody(
    phase: CheckPhase | "config_test",
    facts: FrameFacts,
    messages: readonly FrameMessage[]
): string {
    return JSON.stringify({
        type: phase,
        request_id: facts.requestId,
        tenant_id: facts.tenant,
        actor: facts.actor,
        source: { application: "polaris", client: facts.surface },
        model: facts.model,
        metadata: { provider: facts.provider },
        messages
    });
}
