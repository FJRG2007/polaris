/**
 * Opt-in prompt compression: what a long conversation sends is made smaller
 * before it reaches the model, so a turn that would not fit, or would cost a
 * lot, still goes - asked with `X-Polar-Compress`.
 *
 * - `lossless` changes nothing a model reads for meaning: trailing spaces and
 *   blank runs in earlier messages, a tool result repeated word for word by a
 *   later identical one (the earlier says the later has it), and images more
 *   than two of the person's turns back.
 * - `standard` and `aggressive` also replace the stale middle of the
 *   conversation - everything between the first request and the last few
 *   turns - with a summary written by the existing compaction instructions
 *   (`compaction.ts`). Standard keeps the last three turns verbatim,
 *   aggressive only the current one.
 *
 * What is never changed: the newest user turn and everything after it (the
 * exchange the model is in, its tool calls and results included), the first
 * request, system messages, and the pairing of every tool call with its
 * result - the middle is only ever cut at a person's message, so a call and
 * its result are always on the same side, and a deduplicated result keeps its
 * call id and tool name.
 *
 * The summary is written by whatever `summarize` the caller passes - the
 * routed model the turn already runs on, so no message reaches a provider the
 * caller did not already send it to. Pure apart from that callback.
 */

import type { ModelMessage } from "ai";
import { compactionSystem, compactionTranscript, POLAR_SUMMARY_MAX } from "@/lib/polar/compaction";

export const COMPRESS_MODES = ["off", "lossless", "standard", "aggressive"] as const;
export type CompressMode = (typeof COMPRESS_MODES)[number];

/** The request headers that ask for a mode; the first set wins. */
export const COMPRESS_HEADERS = ["x-polar-compress"] as const;

/** The mode a header value names, or null. */
export function compressModeOf(value: string | null | undefined): CompressMode | null {
    const mode = value?.trim().toLowerCase();
    if (!mode) return null;
    if (mode === "true" || mode === "on" || mode === "1") return "standard";
    if (mode === "false" || mode === "0" || mode === "none") return "off";
    return (COMPRESS_MODES as readonly string[]).includes(mode) ? (mode as CompressMode) : null;
}

/** The mode a request asks for in its headers, or null. */
export function requestedCompression(headers: Headers): CompressMode | null {
    for (const name of COMPRESS_HEADERS) {
        const mode = compressModeOf(headers.get(name));
        if (mode) return mode;
    }
    return null;
}

/** Turns kept verbatim, counted in the person's messages from the newest. */
const KEEP_TURNS: Record<"standard" | "aggressive", number> = { standard: 3, aggressive: 1 };
/** Smallest middle worth summarizing, in estimated tokens. */
const MIDDLE_MIN_TOKENS: Record<"standard" | "aggressive", number> = { standard: 3_000, aggressive: 1_000 };
/** The person's turns, from the newest, whose images are kept. */
const IMAGE_TURNS = 2;

const IMAGE_LEFT_OUT = "[An image was here; left out to save room.]";

/** A summary as the conversation carries it. */
export function summaryMessage(summary: string): ModelMessage {
    return {
        role: "assistant",
        content: `Summary of the earlier conversation, kept short to save room:\n${summary.slice(0, POLAR_SUMMARY_MAX)}`
    };
}

/** Tokens a message is estimated to read: a quarter of its characters, an
 *  image by its size. Pure. */
export function estimateTokens(messages: readonly ModelMessage[]): number {
    let chars = 0;
    let images = 0;
    for (const message of messages) {
        if (typeof message.content === "string") {
            chars += message.content.length;
            continue;
        }
        for (const part of message.content) {
            const entry = part as Record<string, unknown>;
            if (entry.type === "text" || entry.type === "reasoning") chars += String(entry.text ?? "").length;
            else if (entry.type === "image" || entry.type === "file") {
                const data = entry.type === "image" ? entry.image : entry.data;
                images += typeof data === "string" ? Math.max(85, Math.floor(data.length / 3000)) : 765;
            } else {
                try {
                    chars += JSON.stringify(entry).length;
                } catch {
                    chars += 0;
                }
            }
        }
    }
    return Math.ceil(chars / 4) + images;
}

/** Index of the newest user message, or -1. */
function lastUserIndex(messages: readonly ModelMessage[]): number {
    for (let index = messages.length - 1; index >= 0; index--) if (messages[index]!.role === "user") return index;
    return -1;
}

function tidyText(text: string): string {
    return text.replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n");
}

function isImage(part: Record<string, unknown>): boolean {
    if (part.type === "image") return true;
    return part.type === "file" && typeof part.mediaType === "string" && part.mediaType.startsWith("image/");
}

function outputKey(part: Record<string, unknown>): string | null {
    try {
        return `${String(part.toolName)}\u0000${JSON.stringify(part.output)}`;
    } catch {
        return null;
    }
}

/**
 * The lossless pass over every message before the newest user turn. Pure: the
 * messages it does not change are the same objects.
 */
export function losslessCompress(messages: readonly ModelMessage[]): ModelMessage[] {
    const frozen = lastUserIndex(messages);
    if (frozen <= 0) return [...messages];
    // The person's turns whose images stay: the newest few.
    const userTurns: number[] = [];
    messages.forEach((message, index) => {
        if (message.role === "user") userTurns.push(index);
    });
    const imageFloor = userTurns.length > IMAGE_TURNS ? userTurns[userTurns.length - IMAGE_TURNS]! : 0;
    // A result repeated later, word for word, by the same tool: the later
    // one is kept, the earlier one points at it.
    const laterOf = new Map<string, string>();
    for (let index = messages.length - 1; index >= 0; index--) {
        const message = messages[index]!;
        if (message.role !== "tool") continue;
        for (const part of message.content) {
            const entry = part as Record<string, unknown>;
            if (entry.type !== "tool-result") continue;
            const key = outputKey(entry);
            if (key && !laterOf.has(key)) laterOf.set(key, String(entry.toolCallId));
        }
    }
    return messages.map((message, index) => {
        if (index >= frozen || message.role === "system") return message;
        if (typeof message.content === "string") {
            const text = tidyText(message.content);
            return text === message.content ? message : ({ ...message, content: text } as ModelMessage);
        }
        let changed = false;
        const content = (message.content as readonly Record<string, unknown>[]).map((part) => {
            if (part.type === "text" && typeof part.text === "string") {
                const text = tidyText(part.text);
                if (text === part.text) return part;
                changed = true;
                return { ...part, text };
            }
            if (message.role === "user" && index < imageFloor && isImage(part)) {
                changed = true;
                return { type: "text", text: IMAGE_LEFT_OUT };
            }
            if (part.type === "tool-result") {
                const key = outputKey(part);
                const later = key ? laterOf.get(key) : undefined;
                if (later && later !== part.toolCallId) {
                    changed = true;
                    return { ...part, output: { type: "text", value: `[Same result as the later call ${later}.]` } };
                }
            }
            return part;
        });
        return changed ? ({ ...message, content } as ModelMessage) : message;
    });
}

/** A model message as the compaction transcript reads one. */
function transcriptMessage(message: ModelMessage): { role: string; parts: unknown[] } {
    if (typeof message.content === "string") return { role: message.role, parts: [{ type: "text", text: message.content }] };
    const parts: unknown[] = [];
    for (const part of message.content as readonly Record<string, unknown>[]) {
        if (part.type === "text") parts.push({ type: "text", text: part.text });
        else if (part.type === "tool-call") {
            parts.push({ type: "dynamic-tool", toolName: part.toolName, input: part.input, state: "input-available" });
        } else if (part.type === "tool-result") {
            parts.push({ type: "dynamic-tool", toolName: part.toolName, output: part.output, state: "output-available" });
        } else if (part.type === "image" || part.type === "file") parts.push({ type: "file", filename: part.filename ?? "" });
    }
    return { role: message.role === "tool" ? "assistant" : message.role, parts };
}

/** Where the stale middle starts and ends, or null when there is none worth
 *  summarizing. Cut only at a person's message, never between a call and its
 *  result. Pure. */
export function staleMiddle(
    messages: readonly ModelMessage[],
    mode: "standard" | "aggressive"
): { start: number; end: number } | null {
    const users: number[] = [];
    messages.forEach((message, index) => {
        if (message.role === "user") users.push(index);
    });
    const keep = KEEP_TURNS[mode];
    if (users.length < keep + 2) return null;
    const start = users[0]! + 1;
    const end = users[users.length - keep]!;
    if (end - start < 2) return null;
    const middle = messages.slice(start, end).filter((message) => message.role !== "system");
    if (estimateTokens(middle) < MIDDLE_MIN_TOKENS[mode]) return null;
    return { start, end };
}

export interface CompressResult {
    messages: ModelMessage[];
    mode: CompressMode;
    /** Estimated tokens the compressed messages read less than the originals. */
    savedTokens: number;
}

/** Writes a summary of a transcript under the given instructions. */
export type Summarize = (input: { system: string; prompt: string }) => Promise<string>;

/**
 * `messages` compressed in `mode`. A summary that cannot be written leaves
 * the lossless result: compression never fails a turn.
 */
export async function compressMessages(
    messages: readonly ModelMessage[],
    mode: CompressMode,
    summarize?: Summarize
): Promise<CompressResult> {
    if (mode === "off") return { messages: [...messages], mode, savedTokens: 0 };
    const before = estimateTokens(messages);
    let out = losslessCompress(messages);
    if ((mode === "standard" || mode === "aggressive") && summarize) {
        const middle = staleMiddle(out, mode);
        if (middle) {
            const stale = out.slice(middle.start, middle.end);
            const kept = stale.filter((message) => message.role === "system");
            try {
                const summary = (
                    await summarize({
                        system: compactionSystem(null),
                        prompt: compactionTranscript(
                            null,
                            stale.filter((message) => message.role !== "system").map(transcriptMessage)
                        )
                    })
                ).trim();
                if (summary) {
                    const next = [...out.slice(0, middle.start), ...kept, summaryMessage(summary), ...out.slice(middle.end)];
                    if (estimateTokens(next) < estimateTokens(out)) out = next;
                }
            } catch (error) {
                console.warn("polar: compression summary failed", error instanceof Error ? error.message : error);
            }
        }
    }
    return { messages: out, mode, savedTokens: Math.max(0, before - estimateTokens(out)) };
}

/** The headers an answer reports its compression in. */
export function compressionHeaders(result: Pick<CompressResult, "mode" | "savedTokens"> | null): Record<string, string> {
    if (!result || result.mode === "off") return {};
    const saved = String(result.savedTokens);
    return {
        "X-Polar-Compress": result.mode,
        "X-Polar-Compress-Saved-Tokens": saved
    };
}
