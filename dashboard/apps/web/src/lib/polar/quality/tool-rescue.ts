/**
 * Tool calls a model wrote as text, read back into real calls.
 *
 * A model served through an API whose tool channel it was not trained on - an
 * open model behind an OpenAI-compatible endpoint, most often - knows how to
 * call a tool, and writes the call in its own chat template's markup instead
 * of the API's field. The same model answers through its maker's app as a
 * capable agent and through Polar as one that "cannot use tools"; reading the
 * markup back is what makes it the same model here.
 *
 * Dialects read (each as its family writes it, including unclosed endings):
 *
 * - Llama / Groq: `<function=NAME>{json}</function>`, `<function=NAME{json}</function>`
 * - Qwen3-Coder: `<function=NAME><parameter=KEY>VALUE</parameter></function>`,
 *   with or without `<tool_call>` around it
 * - Hermes / Qwen2.5: `<tool_call>{"name": ..., "arguments": ...}</tool_call>`
 * - Anthropic's text template: `<function_calls><invoke name="NAME">
 *   <parameter name="KEY">VALUE</parameter></invoke></function_calls>`
 * - Mistral: `[TOOL_CALLS][{"name": ..., "arguments": ...}]`
 * - An answer that is only `{"name": ..., "arguments": ...}` (or a list of
 *   them, or that in a ```json fence) while tools were offered
 *
 * A call is only made for a tool the request offered, and only when its
 * arguments match that tool's schema; anything else stays text exactly as the
 * model wrote it, and Automatic still learns the model garbles its calls
 * (`toolMarkupIn`).
 *
 * Bounded and linear: the text read is capped, every tag is found with
 * `indexOf` over positions that only move forward, two spans of the same tag
 * never overlap, and no regular expression can backtrack over model output.
 * Pure and safe in the browser.
 */

import { balancedEnd, matchesSchema, parseLenientJson, propertySchema, valueForSchema } from "@/lib/polar/quality/json-repair";

/** Longest text read for calls; a longer answer is left as it is. */
export const RESCUE_SCAN_MOST = 200_000;
/** Most calls read out of one answer. */
export const RESCUE_CALLS_MOST = 32;
/** Most openings of one tag looked at in one answer. */
const OPENINGS_MOST = 2_048;
/** Longest tool name read. */
const NAME_MOST = 128;

/** A tool the request offered: its name and its input schema. */
export interface OfferedTool {
    name: string;
    inputSchema: unknown;
}

/** One call read out of the text: the tool and its input as JSON. */
export interface RescuedCall {
    toolName: string;
    input: string;
}

export interface Rescue {
    /** The text with every rescued call taken out. */
    text: string;
    calls: RescuedCall[];
}

/** The openings that start a call in some dialect; a streaming reader holds
 *  the text back from the first of these on (`rescue-middleware.ts`). */
export const CALL_MARKERS = ["<function=", "<function_calls>", "<tool_call>", "<invoke ", "<invoke\n", "[TOOL_CALLS]"] as const;

type Tools = ReadonlyMap<string, OfferedTool>;

/** The offered tools by name. */
export function toolIndex(tools: readonly OfferedTool[]): Map<string, OfferedTool> {
    return new Map(tools.map((tool) => [tool.name, tool]));
}

/** The offered tool a written name means: as written, or without the
 *  `functions.` prefix OpenAI's own template puts before it. */
function toolNamed(name: string, tools: Tools): OfferedTool | null {
    const trimmed = name.trim();
    return tools.get(trimmed) ?? (trimmed.startsWith("functions.") ? (tools.get(trimmed.slice(10)) ?? null) : null);
}

/** The call for a name and arguments, when the tool exists and the
 *  arguments are what its schema asks. */
function callOf(name: string, args: unknown, tools: Tools): RescuedCall | null {
    const tool = toolNamed(name, tools);
    if (!tool) return null;
    let value: unknown = args ?? {};
    // Hermes and OpenAI's own shape carry the arguments as a JSON string.
    if (typeof value === "string") {
        const parsed = value.trim() ? parseLenientJson(value) : { ok: true as const, value: {} };
        if (!parsed.ok) return null;
        value = parsed.value;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    if (!matchesSchema(value, tool.inputSchema)) return null;
    return { toolName: tool.name, input: JSON.stringify(value) };
}

/** A `{name, arguments}` object (or `parameters`, `input`, `args`) as a call. */
function callOfObject(value: unknown, tools: Tools): RescuedCall | null {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    // `{"type": "function", "function": {"name", "arguments"}}`.
    if (typeof record.function === "object" && record.function !== null && typeof record.name !== "string") {
        return callOfObject(record.function, tools);
    }
    const name = record.name ?? record.tool ?? record.tool_name;
    if (typeof name !== "string" || name.length > NAME_MOST) return null;
    const args = record.arguments ?? record.parameters ?? record.input ?? record.args;
    return callOf(name, args, tools);
}

/** Every call a JSON value holds (one object or a list), or null when any
 *  entry is not a call. */
function callsOfJson(text: string, tools: Tools): RescuedCall[] | null {
    const parsed = parseLenientJson(text);
    if (!parsed.ok) return null;
    const entries = Array.isArray(parsed.value) ? parsed.value : [parsed.value];
    if (entries.length === 0 || entries.length > RESCUE_CALLS_MOST) return null;
    const calls: RescuedCall[] = [];
    for (const entry of entries) {
        const call = callOfObject(entry, tools);
        if (!call) return null;
        calls.push(call);
    }
    return calls;
}

/**
 * Sorted positions of one string in the text, found once in a single pass;
 * `after` answers the first one at or after an index by binary search.
 */
class Positions {
    private readonly at: number[] = [];
    readonly overflow: boolean;
    constructor(text: string, needle: string) {
        let from = 0;
        let overflow = false;
        for (;;) {
            const found = text.indexOf(needle, from);
            if (found < 0) break;
            if (this.at.length >= OPENINGS_MOST) {
                overflow = true;
                break;
            }
            this.at.push(found);
            from = found + needle.length;
        }
        this.overflow = overflow;
    }
    /** The first position at or after `index`, or -1. */
    after(index: number): number {
        let low = 0;
        let high = this.at.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (this.at[middle]! < index) low = middle + 1;
            else high = middle;
        }
        return low < this.at.length ? this.at[low]! : -1;
    }
}

/** Where a tag's body ends: at its closer when that comes before the next
 *  opening of the same tag, else at that opening (or the end of the text) -
 *  the call was left unclosed. */
function bodyEnd(
    text: string,
    from: number,
    openers: Positions,
    closers: Positions,
    closeLength: number,
    limit = text.length
): { content: number; end: number } {
    const close = closers.after(from);
    const next = openers.after(from);
    const stop = Math.min(next < 0 ? limit : next, limit);
    if (close >= 0 && close < stop) return { content: close, end: close + closeLength };
    return { content: stop, end: stop };
}

/** A name written right at `at`: letters, digits and `_ . - :`. */
function nameAt(text: string, at: number): string {
    let end = at;
    while (end < text.length && end - at < NAME_MOST && /[\w.:-]/.test(text[end]!)) end++;
    return text.slice(at, end);
}

/** The `<parameter=KEY>VALUE</parameter>` or `<parameter name="KEY">VALUE`
 *  pairs of a body, as an object typed by the tool's schema; null when the
 *  body holds anything but parameters. */
function xmlParameters(body: string, schema: unknown): Record<string, unknown> | null {
    const out: Record<string, unknown> = {};
    let at = 0;
    const closers = new Positions(body, "</parameter>");
    const openers = new Positions(body, "<parameter");
    if (closers.overflow || openers.overflow) return null;
    for (;;) {
        const open = openers.after(at);
        const between = body.slice(at, open < 0 ? body.length : open);
        if (between.trim() !== "" && between.trim() !== "</parameter>") return null;
        if (open < 0) break;
        let cursor = open + "<parameter".length;
        let key: string;
        if (body[cursor] === "=") {
            key = nameAt(body, cursor + 1);
            cursor += 1 + key.length;
        } else {
            const attribute = /\s+name\s{0,8}=\s{0,8}(["']?)([\w.:-]{1,128})\1\s{0,8}/y;
            attribute.lastIndex = cursor;
            const found = attribute.exec(body);
            if (!found) return null;
            key = found[2]!;
            cursor = attribute.lastIndex;
        }
        if (!key || body[cursor] !== ">") return null;
        const { content, end } = bodyEnd(body, cursor + 1, openers, closers, "</parameter>".length);
        out[key] = valueForSchema(body.slice(cursor + 1, content), propertySchema(schema, key));
        at = end;
    }
    return out;
}

/** The arguments of a function body: JSON, XML parameters, or nothing. */
function argumentsOf(body: string, schema: unknown): unknown {
    const trimmed = body.trim();
    if (!trimmed) return {};
    if (trimmed.startsWith("{")) {
        const end = balancedEnd(trimmed, 0);
        // What follows the object is the model running on: not part of it.
        const json = end > 0 && trimmed.slice(end).trim() === "" ? trimmed : end > 0 ? trimmed.slice(0, end) : trimmed;
        const parsed = parseLenientJson(json);
        return parsed.ok ? parsed.value : undefined;
    }
    if (trimmed.startsWith("<parameter")) return xmlParameters(trimmed, schema) ?? undefined;
    return undefined;
}

/** A span of the text that was a call, and the calls it held. */
interface Span {
    start: number;
    end: number;
    calls: RescuedCall[];
}

class Scanner {
    private readonly cache = new Map<string, Positions>();
    overflow = false;
    constructor(
        readonly text: string,
        readonly tools: Tools
    ) {}

    positions(needle: string): Positions {
        let found = this.cache.get(needle);
        if (!found) {
            found = new Positions(this.text, needle);
            if (found.overflow) this.overflow = true;
            this.cache.set(needle, found);
        }
        return found;
    }

    /** `<function=NAME ...>` at `start`, inside `[start, limit)`. */
    func(start: number, limit: number): Span | null {
        const text = this.text;
        const nameStart = start + "<function=".length;
        const name = nameAt(text, nameStart);
        if (!name) return null;
        let cursor = nameStart + name.length;
        if (text[cursor] === ">") cursor++;
        const { content, end } = bodyEnd(
            text,
            cursor,
            this.positions("<function="),
            this.positions("</function>"),
            "</function>".length,
            limit
        );
        const tool = toolNamed(name, this.tools);
        if (!tool) return null;
        let bodyStop = content;
        let spanEnd = end;
        if (end === content) {
            // Left unclosed: the call is its JSON object, and what the model
            // wrote after it is still its answer.
            let brace = cursor;
            while (brace < content && /\s/.test(text[brace]!)) brace++;
            if (text[brace] === "{") {
                const close = balancedEnd(text, brace, content);
                if (close > 0 && close <= content) bodyStop = spanEnd = close;
            }
        }
        const args = argumentsOf(text.slice(cursor, bodyStop), tool.inputSchema);
        if (args === undefined) return null;
        const call = callOf(name, args, this.tools);
        return call ? { start, end: spanEnd, calls: [call] } : null;
    }

    /** `<invoke name="NAME">` at `start`, inside `[start, limit)`. */
    invoke(start: number, limit: number): Span | null {
        const text = this.text;
        const attribute = /<invoke\s{1,8}name\s{0,8}=\s{0,8}(["']?)([\w.:-]{1,128})\1\s{0,8}>/y;
        attribute.lastIndex = start;
        const found = attribute.exec(text);
        if (!found) return null;
        const name = found[2]!;
        const tool = toolNamed(name, this.tools);
        if (!tool) return null;
        const { content, end } = bodyEnd(
            text,
            attribute.lastIndex,
            this.positions("<invoke"),
            this.positions("</invoke>"),
            "</invoke>".length,
            limit
        );
        const args = argumentsOf(text.slice(attribute.lastIndex, content), tool.inputSchema);
        if (args === undefined) return null;
        const call = callOf(name, args, this.tools);
        return call ? { start, end, calls: [call] } : null;
    }

    /** `<function_calls>` and every invoke inside it; all or none. */
    functionCalls(start: number): Span | null {
        const open = "<function_calls>";
        const { content, end } = bodyEnd(
            this.text,
            start + open.length,
            this.positions(open),
            this.positions("</function_calls>"),
            "</function_calls>".length
        );
        const calls: RescuedCall[] = [];
        let at = start + open.length;
        const invokes = this.positions("<invoke");
        for (;;) {
            const next = invokes.after(at);
            const until = next < 0 || next >= content ? content : next;
            if (this.text.slice(at, until).trim() !== "") return null;
            if (until === content) break;
            const span = this.invoke(next, content);
            if (!span) return null;
            calls.push(...span.calls);
            if (calls.length > RESCUE_CALLS_MOST) return null;
            at = span.end;
        }
        return calls.length > 0 ? { start, end, calls } : null;
    }

    /** `<tool_call>` holding JSON or a `<function=...>`. */
    toolCall(start: number): Span | null {
        const open = "<tool_call>";
        const { content, end } = bodyEnd(
            this.text,
            start + open.length,
            this.positions(open),
            this.positions("</tool_call>"),
            "</tool_call>".length
        );
        const from = start + open.length;
        const body = this.text.slice(from, content);
        const trimmed = body.trim();
        if (trimmed.startsWith("<function=")) {
            const offset = from + body.indexOf("<function=");
            const span = this.func(offset, content);
            if (!span || this.text.slice(span.end, content).trim() !== "") return null;
            return { start, end, calls: span.calls };
        }
        if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
        const calls = callsOfJson(trimmed, this.tools);
        return calls ? { start, end, calls } : null;
    }

    /** `[TOOL_CALLS]` and the JSON list after it. */
    mistral(start: number): Span | null {
        let at = start + "[TOOL_CALLS]".length;
        while (at < this.text.length && /\s/.test(this.text[at]!)) at++;
        const next = this.positions("[TOOL_CALLS]").after(start + 1);
        const end = balancedEnd(this.text, at, next < 0 ? this.text.length : next);
        if (end < 0) return null;
        const calls = callsOfJson(this.text.slice(at, end), this.tools);
        return calls ? { start, end, calls } : null;
    }

    spanAt(start: number): Span | null {
        const text = this.text;
        if (text.startsWith("<function_calls>", start)) return this.functionCalls(start);
        if (text.startsWith("<function=", start)) return this.func(start, text.length);
        if (text.startsWith("<tool_call>", start)) return this.toolCall(start);
        if (text.startsWith("<invoke", start)) return this.invoke(start, text.length);
        if (text.startsWith("[TOOL_CALLS]", start)) return this.mistral(start);
        return null;
    }
}

/** The text of an answer that is a single JSON value, fence or not. */
function wholeJson(text: string): string | null {
    let body = text.trim();
    const fence = /^```(?:json|JSON)?[ \t]*\r?\n/.exec(body);
    if (fence) {
        if (!body.endsWith("```")) return null;
        body = body.slice(fence[0].length, -3).trim();
    }
    return body.startsWith("{") || body.startsWith("[") ? body : null;
}

/**
 * The calls written as text in `text`, for the tools offered, with the text
 * left once they are taken out; null when none was rescued. A call that names
 * a tool not offered, or whose arguments do not match its schema, stays in the
 * text as it was.
 */
export function rescueToolCalls(text: string, tools: Tools): Rescue | null {
    if (tools.size === 0 || text.length === 0 || text.length > RESCUE_SCAN_MOST) return null;
    const scanner = new Scanner(text, tools);
    const spans: Span[] = [];
    let count = 0;
    let at = 0;
    while (at < text.length) {
        // The earliest opening of any dialect from here; a tag only counts at
        // its own `<` (or `[`), never inside a span already read.
        let next = -1;
        for (const marker of ["<function=", "<function_calls>", "<tool_call>", "<invoke", "[TOOL_CALLS]"]) {
            const found = scanner.positions(marker).after(at);
            if (found >= 0 && (next < 0 || found < next)) next = found;
        }
        if (scanner.overflow) return null;
        if (next < 0) break;
        const span = scanner.spanAt(next);
        if (span) {
            count += span.calls.length;
            if (count > RESCUE_CALLS_MOST) return null;
            spans.push(span);
            at = span.end;
        } else {
            at = next + 1;
        }
    }
    if (spans.length === 0) {
        const json = wholeJson(text);
        if (!json) return null;
        const calls = callsOfJson(json, tools);
        return calls ? { text: "", calls } : null;
    }
    let rest = "";
    let from = 0;
    for (const span of spans) {
        rest += text.slice(from, span.start);
        from = span.end;
    }
    rest += text.slice(from);
    return { text: tidy(rest), calls: spans.flatMap((span) => span.calls) };
}

/** What is left of the text once calls are taken out: no blank run where a
 *  call stood, nothing but whitespace read as nothing. */
function tidy(text: string): string {
    if (text.trim() === "") return "";
    return text.replace(/\n{3,}/g, "\n\n").trimEnd();
}
