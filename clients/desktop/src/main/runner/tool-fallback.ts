/**
 * Tools for a model, or a server, that takes no `tools` field: the tools are
 * described in the system prompt, the model writes each call as a
 * `<tool_call>{"name": ..., "arguments": {...}}</tool_call>` block in its
 * text - the Hermes function-calling format most open-weight chat templates
 * were trained on - and the runner reads the blocks back into `tool-call`
 * events, so Polaris runs the tools exactly as it does for a native call.
 *
 * What a model writes is untrusted text. A block is read only up to a fixed
 * size, its JSON is repaired only for the slips small models make (code
 * fences, single quotes, unquoted keys, trailing commas, Python's literals, a
 * missing closing brace), keys that would reach an object's prototype are
 * dropped, and a call is kept only when it names an offered tool and its
 * arguments satisfy that tool's JSON schema. Polaris checks the input once
 * more against the tool's own schema before it runs anything.
 *
 * Pure.
 */

import type * as protocol from "../../../../../dashboard/packages/core/src/runner-protocol";

type ChatEvent = protocol.RunnerChatEvent;
type ToolCallEvent = Extract<ChatEvent, { kind: "tool-call"; }>;
type LocalTurn = NonNullable<(protocol.ServerMessage & { type: "chat.turn"; })["local"]>;
export type OfferedTool = NonNullable<LocalTurn["tools"]>[number];

export const TOOL_CALL_OPEN = "<tool_call>";
export const TOOL_CALL_CLOSE = "</tool_call>";

export const FALLBACK_LIMITS = {
    /** The most characters one block is read from. */
    blockChars: 32_000,
    /** The most calls one answer may ask for. */
    calls: 16,
    /** The deepest an argument value or a schema is followed. */
    depth: 32,
    /** The most text held back while the calls are written. */
    heldChars: 256_000
} as const;

/** Keys never copied out of a model's JSON. */
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** The system prompt's part that offers the tools. Pure. */
export function toolPrompt(tools: readonly OfferedTool[]): string {
    const listed = tools.map((tool) => ({
        type: "function",
        function: { name: tool.name, ...(tool.description ? { description: tool.description } : {}), parameters: tool.parameters }
    }));
    return [
        "You can call the tools listed below. To call one, write a block like this, with the arguments as a JSON object that follows the tool's parameters:",
        `${TOOL_CALL_OPEN}\n{"name": "<tool name>", "arguments": {}}\n${TOOL_CALL_CLOSE}`,
        "Write one block per call and nothing after the last block. Each result comes back in a <tool_response> block. Call only the tools listed here, and answer in plain text when no tool is needed.",
        `<tools>\n${JSON.stringify(listed)}\n</tools>`
    ].join("\n\n");
}

/** A tool result as the model reads it in the prompt. Pure. */
export function toolResponseText(name: string | undefined, text: string): string {
    return `<tool_response>\n${JSON.stringify({ ...(name ? { name } : {}), content: text })}\n</tool_response>`;
}

/** An earlier call as the model wrote it. Pure. */
export function toolCallText(name: string, input: string): string {
    let args: unknown = {};
    try {
        args = JSON.parse(input);
    } catch {
        args = {};
    }
    return `${TOOL_CALL_OPEN}\n${JSON.stringify({ name, arguments: args })}\n${TOOL_CALL_CLOSE}`;
}

// ---- JSON repair --------------------------------------------------------------------

const PYTHON_LITERALS: Record<string, string> = { True: "true", False: "false", None: "null" };

/**
 * The JSON a model meant, or null. Strict JSON first; else one pass that
 * rewrites single-quoted strings, quotes bare keys, maps Python's literals,
 * drops trailing commas and closes what was left open. Anything it cannot
 * make sense of stays null - it never guesses a value. Pure.
 */
export function repairJson(raw: string): unknown {
    let text = raw.slice(0, FALLBACK_LIMITS.blockChars).trim();
    const fence = /^```[a-zA-Z]*\s*([\s\S]*?)\s*(```)?$/.exec(text);
    if (fence) text = fence[1]!.trim();
    const start = text.indexOf("{");
    if (start < 0) return null;
    text = text.slice(start);
    try {
        return JSON.parse(text);
    } catch {
        // repaired below
    }
    let out = "";
    const closers: string[] = [];
    let i = 0;
    while (i < text.length) {
        const ch = text[i]!;
        if (ch === "\"" || ch === "'") {
            const { value, next } = readString(text, i);
            out += JSON.stringify(value);
            i = next;
            continue;
        }
        if (ch === "{" || ch === "[") {
            closers.push(ch === "{" ? "}" : "]");
            out += ch;
            i += 1;
            continue;
        }
        if (ch === "}" || ch === "]") {
            out = out.replace(/,\s*$/, "");
            if (closers.length === 0 || closers[closers.length - 1] !== ch) return null;
            closers.pop();
            out += ch;
            i += 1;
            if (closers.length === 0) break;
            continue;
        }
        const number = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i, i + 64))?.[0];
        if (number) {
            out += number;
            i += number.length;
            continue;
        }
        const word = /^[A-Za-z_$][\w$-]*/.exec(text.slice(i, i + 200))?.[0];
        if (word) {
            const after = text.slice(i + word.length).trimStart();
            if (after.startsWith(":")) out += JSON.stringify(word);
            else if (word in PYTHON_LITERALS) out += PYTHON_LITERALS[word];
            else if (word === "true" || word === "false" || word === "null") out += word;
            else return null;
            i += word.length;
            continue;
        }
        out += ch;
        i += 1;
    }
    out = out.replace(/,\s*$/, "");
    while (closers.length > 0) out += closers.pop();
    try {
        return JSON.parse(out);
    } catch {
        return null;
    }
}

/** A quoted string from `at`, in either quote, to its closing quote or the end. */
function readString(text: string, at: number): { value: string; next: number; } {
    const quote = text[at]!;
    let value = "";
    let i = at + 1;
    while (i < text.length) {
        const ch = text[i]!;
        if (ch === "\\" && i + 1 < text.length) {
            const escaped = text[i + 1]!;
            const simple: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", "\"": "\"", "'": "'", "\\": "\\", "/": "/" };
            if (escaped === "u" && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) {
                value += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16));
                i += 6;
                continue;
            }
            value += simple[escaped] ?? escaped;
            i += 2;
            continue;
        }
        if (ch === quote) return { value, next: i + 1 };
        value += ch;
        i += 1;
    }
    return { value, next: i };
}

/** A copy of parsed JSON with no prototype-reaching key, or null past the depth limit. Pure. */
export function sanitizeJson(value: unknown, depth = 0): unknown {
    if (depth > FALLBACK_LIMITS.depth) throw new RangeError("too deep");
    if (Array.isArray(value)) return value.map((entry) => sanitizeJson(entry, depth + 1));
    if (value && typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(value)) {
            if (UNSAFE_KEYS.has(key)) continue;
            out[key] = sanitizeJson(entry, depth + 1);
        }
        return out;
    }
    return value;
}

// ---- schema check -------------------------------------------------------------------

type Schema = Record<string, unknown>;

const own = (record: object, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);

function typeMatches(type: string, value: unknown): boolean {
    switch (type) {
        case "object":
            return value !== null && typeof value === "object" && !Array.isArray(value);
        case "array":
            return Array.isArray(value);
        case "string":
            return typeof value === "string";
        case "number":
            return typeof value === "number" && Number.isFinite(value);
        case "integer":
            return typeof value === "number" && Number.isInteger(value);
        case "boolean":
            return typeof value === "boolean";
        case "null":
            return value === null;
        default:
            return true;
    }
}

/**
 * Whether `value` satisfies `schema`, for the JSON Schema a tool's parameters
 * are written in: `type`, `enum`, `const`, `required`, `properties`,
 * `additionalProperties: false`, `items`, `anyOf`/`oneOf`/`allOf`, and the
 * length and range bounds. A keyword it does not know (`$ref`, `format`) is
 * passed: Polaris checks the input again against the tool itself. Pure.
 */
export function satisfiesSchema(schema: unknown, value: unknown, depth = 0): boolean {
    if (depth > FALLBACK_LIMITS.depth) return false;
    if (schema === true || schema === undefined || schema === null || typeof schema !== "object" || Array.isArray(schema)) return schema !== false;
    const s = schema as Schema;
    if (Array.isArray(s.enum) && !s.enum.some((option) => JSON.stringify(option) === JSON.stringify(value))) return false;
    if ("const" in s && JSON.stringify(s.const) !== JSON.stringify(value)) return false;
    const types = typeof s.type === "string" ? [s.type] : Array.isArray(s.type) ? s.type.filter((t): t is string => typeof t === "string") : [];
    if (types.length > 0 && !types.some((type) => typeMatches(type, value))) return false;
    if (Array.isArray(s.anyOf) && !s.anyOf.some((sub) => satisfiesSchema(sub, value, depth + 1))) return false;
    if (Array.isArray(s.oneOf) && s.oneOf.filter((sub) => satisfiesSchema(sub, value, depth + 1)).length !== 1) return false;
    if (Array.isArray(s.allOf) && !s.allOf.every((sub) => satisfiesSchema(sub, value, depth + 1))) return false;
    if (typeof value === "string") {
        if (typeof s.minLength === "number" && value.length < s.minLength) return false;
        if (typeof s.maxLength === "number" && value.length > s.maxLength) return false;
    }
    if (typeof value === "number") {
        if (typeof s.minimum === "number" && value < s.minimum) return false;
        if (typeof s.maximum === "number" && value > s.maximum) return false;
        if (typeof s.exclusiveMinimum === "number" && value <= s.exclusiveMinimum) return false;
        if (typeof s.exclusiveMaximum === "number" && value >= s.exclusiveMaximum) return false;
    }
    if (Array.isArray(value)) {
        if (typeof s.minItems === "number" && value.length < s.minItems) return false;
        if (typeof s.maxItems === "number" && value.length > s.maxItems) return false;
        if (s.items && typeof s.items === "object" && !Array.isArray(s.items) && !value.every((entry) => satisfiesSchema(s.items, entry, depth + 1))) return false;
    }
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        const properties = s.properties && typeof s.properties === "object" ? (s.properties as Record<string, unknown>) : {};
        if (Array.isArray(s.required) && !s.required.every((key) => typeof key !== "string" || own(record, key))) return false;
        for (const [key, entry] of Object.entries(record)) {
            if (own(properties, key)) {
                if (!satisfiesSchema(properties[key], entry, depth + 1)) return false;
            } else if (s.additionalProperties === false) {
                return false;
            } else if (s.additionalProperties && typeof s.additionalProperties === "object" && !satisfiesSchema(s.additionalProperties, entry, depth + 1)) {
                return false;
            }
        }
    }
    return true;
}

// ---- reading an answer --------------------------------------------------------------

/** What an answer's held text says: the words outside the blocks, the calls that
 *  read and check, and how many blocks did not. Pure. */
export function readToolCalls(text: string, tools: readonly OfferedTool[], turnId: string): { text: string; calls: ToolCallEvent[]; refused: number; } {
    const held = text.slice(0, FALLBACK_LIMITS.heldChars);
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    const calls: ToolCallEvent[] = [];
    let words = "";
    let refused = 0;
    let at = 0;
    while (at < held.length) {
        const open = held.indexOf(TOOL_CALL_OPEN, at);
        if (open < 0) {
            words += held.slice(at);
            break;
        }
        words += held.slice(at, open);
        const bodyStart = open + TOOL_CALL_OPEN.length;
        const close = held.indexOf(TOOL_CALL_CLOSE, bodyStart);
        const body = held.slice(bodyStart, close < 0 ? held.length : close);
        at = close < 0 ? held.length : close + TOOL_CALL_CLOSE.length;
        if (calls.length >= FALLBACK_LIMITS.calls || body.length > FALLBACK_LIMITS.blockChars) {
            refused += 1;
            continue;
        }
        const call = readCall(body, byName);
        if (!call) {
            refused += 1;
            continue;
        }
        calls.push({ kind: "tool-call", callId: `${turnId}-fallback-${calls.length}`.slice(0, 200), name: call.name, input: call.input });
    }
    return { text: words.trim(), calls, refused };
}

function readCall(body: string, byName: ReadonlyMap<string, OfferedTool>): { name: string; input: Record<string, unknown>; } | null {
    let parsed: unknown;
    try {
        parsed = sanitizeJson(repairJson(body));
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const name = record.name;
    if (typeof name !== "string") return null;
    const tool = byName.get(name);
    if (!tool) return null;
    // Some models write the arguments as a JSON string.
    let input: unknown = record.arguments ?? record.parameters ?? {};
    if (typeof input === "string") {
        try {
            input = sanitizeJson(repairJson(input));
        } catch {
            return null;
        }
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) return null;
    if (!satisfiesSchema(tool.parameters, input)) return null;
    return { name: tool.name, input: input as Record<string, unknown> };
}

/**
 * An answer's text as it streams: everything before the first
 * `<tool_call>` passes at once; from there on it is held, to be read as calls
 * when the answer ends. A tail that could be the start of the tag waits for
 * the next piece.
 */
export class ToolTextFilter {
    #held = "";
    #holding = false;
    #tail = "";

    /** The text that may be shown now. */
    push(chunk: string): string {
        if (this.#holding) {
            if (this.#held.length < FALLBACK_LIMITS.heldChars) this.#held += chunk.slice(0, FALLBACK_LIMITS.heldChars - this.#held.length);
            return "";
        }
        const text = this.#tail + chunk;
        this.#tail = "";
        const open = text.indexOf(TOOL_CALL_OPEN);
        if (open >= 0) {
            this.#holding = true;
            this.#held = text.slice(open, open + FALLBACK_LIMITS.heldChars);
            return text.slice(0, open);
        }
        // Keep back the longest end of the text that begins the tag.
        for (let keep = Math.min(TOOL_CALL_OPEN.length - 1, text.length); keep > 0; keep -= 1) {
            if (TOOL_CALL_OPEN.startsWith(text.slice(text.length - keep))) {
                this.#tail = text.slice(text.length - keep);
                return text.slice(0, text.length - keep);
            }
        }
        return text;
    }

    /** What was held, once the answer is over: the leftover words and the calls. */
    finish(tools: readonly OfferedTool[], turnId: string): { text: string; calls: ToolCallEvent[]; refused: number; } {
        if (!this.#holding) {
            const text = this.#tail;
            this.#tail = "";
            return { text, calls: [], refused: 0 };
        }
        return readToolCalls(this.#held, tools, turnId);
    }
}
