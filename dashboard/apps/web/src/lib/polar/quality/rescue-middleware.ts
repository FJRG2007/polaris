/**
 * The middleware that turns tool calls a model wrote as text into the real
 * calls the AI SDK runs (`tool-rescue.ts` reads them), on every Polar model
 * step (`router/plan.ts`), streamed or not.
 *
 * Streaming shows text as it arrives and holds nothing back until a call's
 * opening appears: from there that block's text waits for its end, is read,
 * and goes out as the words around the call plus the call itself. The held
 * text is capped; past the cap it is shown as written. An answer that opens
 * with `{` or a ```json fence is held the same way, since that is what a
 * JSON-only call looks like, and let go as soon as it plainly is not one.
 *
 * Groq refuses a call whose tool call it could not parse (`tool_use_failed`)
 * and returns what the model wrote as `failed_generation`; that text is read
 * the same way, so the call goes ahead instead of failing the step.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import type { LanguageModelMiddleware } from "ai";
import {
    CALL_MARKERS,
    RESCUE_SCAN_MOST,
    rescueToolCalls,
    toolIndex,
    type OfferedTool,
    type RescuedCall
} from "@/lib/polar/quality/tool-rescue";

type WrapStream = NonNullable<LanguageModelMiddleware["wrapStream"]>;
type StreamResult = Awaited<ReturnType<Parameters<WrapStream>[0]["doStream"]>>;
type StreamPart = StreamResult["stream"] extends ReadableStream<infer P> ? P : never;
type WrapGenerate = NonNullable<LanguageModelMiddleware["wrapGenerate"]>;
type GenerateResult = Awaited<ReturnType<Parameters<WrapGenerate>[0]["doGenerate"]>>;
type Content = GenerateResult["content"][number];
type CallParams = Parameters<WrapGenerate>[0]["params"];
type FinishReason = GenerateResult["finishReason"];

/** Text read before deciding an answer that opens with `{` is not a call. */
const JSON_DECIDE_CHARS = 512;
/** Longest marker, so a tail that may still become one is held. */
const MARKER_MOST = Math.max(...CALL_MARKERS.map((marker) => marker.length));

/** The function tools a call offers that a rescued call may name; none when
 *  the call forbids tools. */
export function offeredTools(
    params: Pick<CallParams, "tools" | "toolChoice">
): Map<string, OfferedTool> {
    const choice = params.toolChoice;
    if (choice?.type === "none") return new Map();
    const tools: OfferedTool[] = [];
    for (const tool of params.tools ?? []) {
        if (tool.type !== "function") continue;
        if (choice?.type === "tool" && choice.toolName !== tool.name) continue;
        tools.push({ name: tool.name, inputSchema: tool.inputSchema });
    }
    return toolIndex(tools);
}

function callId(): string {
    return `call_${randomUuid().replace(/-/g, "").slice(0, 24)}`;
}

function toolCallPart(call: RescuedCall): Extract<Content, { type: "tool-call" }> {
    return { type: "tool-call", toolCallId: callId(), toolName: call.toolName, input: call.input };
}

/** A finish reason that says the model called tools, once one was rescued. */
function callsFinish(reason: FinishReason): FinishReason {
    if (reason.unified === "tool-calls") return reason;
    if (reason.unified === "length" || reason.unified === "content-filter") return reason;
    return { unified: "tool-calls", raw: reason.raw };
}

const EMPTY_USAGE: GenerateResult["usage"] = {
    inputTokens: {
        total: undefined,
        noCache: undefined,
        cacheRead: undefined,
        cacheWrite: undefined
    },
    outputTokens: { total: undefined, text: undefined, reasoning: undefined }
};

/**
 * What the model wrote, when a provider refused the call because it could not
 * parse it: Groq's `tool_use_failed` with its `failed_generation`. Reads the
 * error's response body, its data and its causes, a few levels deep.
 */
export function failedGeneration(error: unknown, depth = 0): string | null {
    if (depth > 3 || typeof error !== "object" || error === null) return null;
    const record = error as Record<string, unknown>;
    const fromEnvelope = (value: unknown): string | null => {
        if (typeof value !== "object" || value === null) return null;
        const inner = (value as Record<string, unknown>).error ?? value;
        if (typeof inner !== "object" || inner === null) return null;
        const entry = inner as Record<string, unknown>;
        if (entry.code !== "tool_use_failed" && entry.type !== "tool_use_failed") return null;
        return typeof entry.failed_generation === "string" ? entry.failed_generation : null;
    };
    if (
        typeof record.responseBody === "string" &&
        record.responseBody.includes("tool_use_failed")
    ) {
        try {
            const found = fromEnvelope(JSON.parse(record.responseBody));
            if (found !== null) return found;
        } catch {
            // Not JSON; nothing to read.
        }
    }
    return (
        fromEnvelope(record.data) ??
        fromEnvelope(record) ??
        failedGeneration(record.cause, depth + 1)
    );
}

/** A generated answer's text parts read for calls. */
export function rescueContent(
    content: readonly Content[],
    tools: ReadonlyMap<string, OfferedTool>
): Content[] | null {
    let rescued = false;
    const out: Content[] = [];
    for (const part of content) {
        if (part.type !== "text") {
            out.push(part);
            continue;
        }
        const found = rescueToolCalls(part.text, tools);
        if (!found) {
            out.push(part);
            continue;
        }
        rescued = true;
        if (found.text) out.push({ ...part, text: found.text });
        for (const call of found.calls) out.push(toolCallPart(call));
    }
    return rescued ? out : null;
}

/** Whether text that opens an answer may still be a JSON-only call. */
function jsonVerdict(held: string): "yes" | "no" | "maybe" {
    const text = held.trimStart();
    if (text === "") return "maybe";
    if (text.startsWith("{") || text.startsWith("[")) {
        if (
            text.length >= JSON_DECIDE_CHARS &&
            !/["']?name["']?\s{0,4}:/.test(text.slice(0, JSON_DECIDE_CHARS))
        ) {
            return "no";
        }
        return "yes";
    }
    if (text.startsWith("`")) {
        if ("```json".startsWith(text) || "```JSON".startsWith(text)) return "maybe";
        if (text.startsWith("```json") || text.startsWith("```JSON")) return "yes";
        if ("```".startsWith(text)) return "maybe";
        if (text.startsWith("```\n{") || text.startsWith("```\r\n{")) return "yes";
        return text.length < 6 ? "maybe" : "no";
    }
    return "no";
}

/** Where the earliest marker starts in `text`, or -1. */
function markerIn(text: string): number {
    let first = -1;
    for (const marker of CALL_MARKERS) {
        const found = text.indexOf(marker);
        if (found >= 0 && (first < 0 || found < first)) first = found;
    }
    return first;
}

/** How much of the end of `text` could still grow into a marker. */
function heldTail(text: string): number {
    const most = Math.min(text.length, MARKER_MOST - 1);
    for (let length = most; length > 0; length--) {
        const tail = text.slice(text.length - length);
        if (CALL_MARKERS.some((marker) => marker.startsWith(tail))) return length;
    }
    return 0;
}

interface Block {
    /** `pass` shows text as it comes; `hold` keeps it from a marker on;
     *  `json` keeps an answer that opens like a JSON call. */
    mode: "pass" | "hold" | "json";
    /** Text not shown yet in pass mode: a tail that may be a marker, or the
     *  leading whitespace before the answer shows what it opens with. */
    tail: string;
    held: string;
    opened: boolean;
    /** Anything but whitespace seen yet. */
    seen: boolean;
    start: StreamPart;
}

/** The stream with tool calls written as text turned into real ones. */
export function rescueStream(
    tools: ReadonlyMap<string, OfferedTool>
): TransformStream<StreamPart, StreamPart> {
    const blocks = new Map<string, Block>();
    let rescued = false;
    let replacedError = false;

    const show = (
        controller: TransformStreamDefaultController<StreamPart>,
        id: string,
        block: Block,
        text: string
    ) => {
        if (!text) return;
        if (!block.opened) {
            controller.enqueue(block.start);
            block.opened = true;
        }
        controller.enqueue({ type: "text-delta", id, delta: text } as StreamPart);
    };

    /** Pass-mode text: shown up to a marker, with a tail that may be one held. */
    const pass = (
        controller: TransformStreamDefaultController<StreamPart>,
        id: string,
        block: Block,
        text: string
    ) => {
        const at = markerIn(text);
        if (at >= 0) {
            show(controller, id, block, text.slice(0, at));
            block.mode = "hold";
            block.held = text.slice(at);
            block.tail = "";
            return;
        }
        const keep = heldTail(text);
        show(controller, id, block, text.slice(0, text.length - keep));
        block.tail = text.slice(text.length - keep);
    };

    const release = (
        controller: TransformStreamDefaultController<StreamPart>,
        id: string,
        block: Block
    ) => {
        const text = block.held;
        block.held = "";
        block.mode = "pass";
        pass(controller, id, block, text);
    };

    const push = (
        controller: TransformStreamDefaultController<StreamPart>,
        id: string,
        block: Block,
        delta: string
    ) => {
        if (block.mode !== "pass") {
            block.held += delta;
            if (block.held.length > RESCUE_SCAN_MOST) {
                // Too long to be a call: shown as written, never read.
                show(controller, id, block, block.held);
                block.held = "";
                block.mode = "pass";
                block.tail = "";
                return;
            }
            if (block.mode === "json" && jsonVerdict(block.held) === "no")
                release(controller, id, block);
            return;
        }
        const text = block.tail + delta;
        block.tail = "";
        if (!block.seen) {
            const verdict = jsonVerdict(text);
            if (verdict === "maybe" && text.length <= JSON_DECIDE_CHARS) {
                block.tail = text;
                return;
            }
            block.seen = true;
            if (verdict === "yes") {
                block.mode = "json";
                block.held = text;
                return;
            }
        }
        pass(controller, id, block, text);
    };

    /** Ends a block: held text read for calls, the rest shown, then the calls. */
    const end = (
        controller: TransformStreamDefaultController<StreamPart>,
        id: string,
        block: Block,
        endPart: StreamPart | null
    ) => {
        const calls: RescuedCall[] = [];
        if (block.mode !== "pass") {
            const found = rescueToolCalls(block.held, tools);
            if (found) {
                show(controller, id, block, found.text);
                calls.push(...found.calls);
            } else {
                show(controller, id, block, block.held);
            }
        } else {
            show(controller, id, block, block.tail);
        }
        if (block.opened) controller.enqueue(endPart ?? ({ type: "text-end", id } as StreamPart));
        for (const call of calls) controller.enqueue(toolCallPart(call) as StreamPart);
        if (calls.length > 0) rescued = true;
    };

    return new TransformStream<StreamPart, StreamPart>({
        transform(part, controller) {
            switch (part.type) {
                case "text-start":
                    blocks.set(part.id, {
                        mode: "pass",
                        tail: "",
                        held: "",
                        opened: false,
                        seen: false,
                        start: part
                    });
                    return;
                case "text-delta": {
                    const block = blocks.get(part.id);
                    if (!block) return controller.enqueue(part);
                    push(controller, part.id, block, part.delta);
                    return;
                }
                case "text-end": {
                    const block = blocks.get(part.id);
                    if (!block) return controller.enqueue(part);
                    blocks.delete(part.id);
                    end(controller, part.id, block, part);
                    return;
                }
                case "error": {
                    const written = failedGeneration(part.error);
                    const found = written === null ? null : rescueToolCalls(written, tools);
                    if (!found) return controller.enqueue(part);
                    replacedError = true;
                    rescued = true;
                    if (found.text) {
                        const id = `rescued-${callId()}`;
                        controller.enqueue({ type: "text-start", id } as StreamPart);
                        controller.enqueue({
                            type: "text-delta",
                            id,
                            delta: found.text
                        } as StreamPart);
                        controller.enqueue({ type: "text-end", id } as StreamPart);
                    }
                    for (const call of found.calls)
                        controller.enqueue(toolCallPart(call) as StreamPart);
                    return;
                }
                case "finish": {
                    for (const [id, block] of blocks) end(controller, id, block, null);
                    blocks.clear();
                    if (!rescued) return controller.enqueue(part);
                    const reason =
                        replacedError && part.finishReason.unified === "error"
                            ? ({
                                  unified: "tool-calls",
                                  raw: part.finishReason.raw
                              } as FinishReason)
                            : callsFinish(part.finishReason);
                    controller.enqueue({ ...part, finishReason: reason });
                    return;
                }
                default:
                    controller.enqueue(part);
            }
        },
        flush(controller) {
            // A stream that stopped without ending its text still shows it.
            for (const [id, block] of blocks) end(controller, id, block, null);
            blocks.clear();
        }
    });
}

/** A whole stream for calls read out of a refusal (`failedGeneration`). */
function rescuedStream(found: { text: string; calls: RescuedCall[] }): ReadableStream<StreamPart> {
    const parts: StreamPart[] = [{ type: "stream-start", warnings: [] } as StreamPart];
    if (found.text) {
        parts.push({ type: "text-start", id: "rescued" } as StreamPart);
        parts.push({ type: "text-delta", id: "rescued", delta: found.text } as StreamPart);
        parts.push({ type: "text-end", id: "rescued" } as StreamPart);
    }
    for (const call of found.calls) parts.push(toolCallPart(call) as StreamPart);
    parts.push({
        type: "finish",
        usage: EMPTY_USAGE,
        finishReason: { unified: "tool-calls", raw: "tool_calls" }
    } as StreamPart);
    return new ReadableStream<StreamPart>({
        start(controller) {
            for (const part of parts) controller.enqueue(part);
            controller.close();
        }
    });
}

/** The middleware every Polar model step goes through (`router/plan.ts`). */
export const toolRescueMiddleware: LanguageModelMiddleware = {
    wrapGenerate: async ({ doGenerate, params }) => {
        const tools = offeredTools(params);
        if (tools.size === 0) return doGenerate();
        let result: GenerateResult;
        try {
            result = await doGenerate();
        } catch (error) {
            const written = failedGeneration(error);
            const found = written === null ? null : rescueToolCalls(written, tools);
            if (!found) throw error;
            return {
                content: [
                    ...(found.text ? [{ type: "text", text: found.text } as Content] : []),
                    ...found.calls.map(toolCallPart)
                ],
                finishReason: { unified: "tool-calls", raw: "tool_calls" },
                usage: EMPTY_USAGE,
                warnings: []
            } as GenerateResult;
        }
        const content = rescueContent(result.content, tools);
        return content
            ? { ...result, content, finishReason: callsFinish(result.finishReason) }
            : result;
    },
    wrapStream: async ({ doStream, params }) => {
        const tools = offeredTools(params);
        if (tools.size === 0) return doStream();
        let result: StreamResult;
        try {
            result = await doStream();
        } catch (error) {
            const written = failedGeneration(error);
            const found = written === null ? null : rescueToolCalls(written, tools);
            if (!found) throw error;
            return { stream: rescuedStream(found) } as StreamResult;
        }
        return { ...result, stream: result.stream.pipeThrough(rescueStream(tools)) };
    }
};
