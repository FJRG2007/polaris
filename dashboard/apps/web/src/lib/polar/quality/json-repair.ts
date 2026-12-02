/**
 * Reading the JSON a model wrote by hand, and checking it against a tool's
 * schema, for the tool calls it wrote as text (`tool-rescue.ts`).
 *
 * A model that misses its provider's tool-call channel writes JSON the way it
 * writes prose: a trailing comma, single quotes, keys without quotes, Python's
 * `True`/`None`. `parseLenientJson` reads those, and nothing looser: anything
 * it is not sure of is a failure, and a failure leaves the model's text as it
 * was. It is a single pass over its input with a depth cap, so a hostile or
 * enormous answer costs time in proportion to its length and never more.
 *
 * `matchesSchema` is the subset of JSON Schema tool definitions use (type,
 * enum, const, required, properties, additionalProperties, items, anyOf,
 * oneOf, allOf, nullable). An unknown keyword is not a reason to refuse.
 *
 * Pure and safe in the browser.
 */

/** Deepest nesting read; a call's arguments are never this deep. */
export const JSON_DEPTH_MOST = 64;
/** Longest text read as one value. */
export const JSON_CHARS_MOST = 256 * 1024;

export type Lenient = { ok: true; value: unknown } | { ok: false };

const FAIL: Lenient = { ok: false };

class Reader {
    at = 0;
    constructor(readonly text: string) {}

    space(): void {
        const text = this.text;
        while (this.at < text.length) {
            const code = text.charCodeAt(this.at);
            if (code === 32 || code === 9 || code === 10 || code === 13) this.at++;
            else break;
        }
    }

    value(depth: number): unknown {
        if (depth > JSON_DEPTH_MOST) throw FAIL;
        this.space();
        const char = this.text[this.at];
        if (char === "{") return this.object(depth);
        if (char === "[") return this.array(depth);
        if (char === '"' || char === "'") return this.string(char);
        if (char === "-" || char === "+" || (char !== undefined && char >= "0" && char <= "9")) return this.number();
        const word = this.word();
        switch (word) {
            case "true":
            case "True":
                return true;
            case "false":
            case "False":
                return false;
            case "null":
            case "None":
                return null;
            default:
                throw FAIL;
        }
    }

    word(): string {
        const start = this.at;
        const text = this.text;
        while (this.at < text.length && /[A-Za-z0-9_$-]/.test(text[this.at]!)) this.at++;
        return text.slice(start, this.at);
    }

    number(): number {
        const match = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/y;
        match.lastIndex = this.at;
        const found = match.exec(this.text);
        if (!found) throw FAIL;
        this.at += found[0].length;
        const value = Number(found[0]);
        if (!Number.isFinite(value)) throw FAIL;
        return value;
    }

    string(quote: string): string {
        const text = this.text;
        this.at++;
        let out = "";
        let from = this.at;
        while (this.at < text.length) {
            const char = text[this.at]!;
            if (char === quote) {
                out += text.slice(from, this.at);
                this.at++;
                return out;
            }
            if (char === "\\") {
                out += text.slice(from, this.at);
                const next = text[this.at + 1];
                this.at += 2;
                switch (next) {
                    case "n":
                        out += "\n";
                        break;
                    case "t":
                        out += "\t";
                        break;
                    case "r":
                        out += "\r";
                        break;
                    case "b":
                        out += "\b";
                        break;
                    case "f":
                        out += "\f";
                        break;
                    case "u": {
                        const hex = text.slice(this.at, this.at + 4);
                        if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw FAIL;
                        out += String.fromCharCode(parseInt(hex, 16));
                        this.at += 4;
                        break;
                    }
                    case undefined:
                        throw FAIL;
                    default:
                        // `\"`, `\\`, `\/`, `\'` and anything a model escaped
                        // for no reason read as the character itself.
                        out += next;
                }
                from = this.at;
                continue;
            }
            this.at++;
        }
        throw FAIL;
    }

    key(): string {
        this.space();
        const char = this.text[this.at];
        if (char === '"' || char === "'") return this.string(char);
        const word = this.word();
        if (!word || !/^[A-Za-z_$]/.test(word)) throw FAIL;
        return word;
    }

    object(depth: number): Record<string, unknown> {
        this.at++;
        const out: Record<string, unknown> = Object.create(null);
        for (;;) {
            this.space();
            if (this.text[this.at] === "}") {
                this.at++;
                return { ...out };
            }
            const key = this.key();
            this.space();
            if (this.text[this.at] !== ":") throw FAIL;
            this.at++;
            out[key] = this.value(depth + 1);
            this.space();
            const next = this.text[this.at];
            if (next === ",") {
                this.at++;
                continue;
            }
            if (next === "}") {
                this.at++;
                return { ...out };
            }
            throw FAIL;
        }
    }

    array(depth: number): unknown[] {
        this.at++;
        const out: unknown[] = [];
        for (;;) {
            this.space();
            if (this.text[this.at] === "]") {
                this.at++;
                return out;
            }
            out.push(this.value(depth + 1));
            this.space();
            const next = this.text[this.at];
            if (next === ",") {
                this.at++;
                continue;
            }
            if (next === "]") {
                this.at++;
                return out;
            }
            throw FAIL;
        }
    }
}

/** `text` read as one JSON value, forgiving what models get wrong; the whole
 *  text must be the value. */
export function parseLenientJson(text: string): Lenient {
    if (text.length > JSON_CHARS_MOST) return FAIL;
    const trimmed = text.trim();
    if (!trimmed) return FAIL;
    // Strict first: most of what arrives is valid, and the engine's parser is
    // faster than this one.
    try {
        return { ok: true, value: JSON.parse(trimmed) };
    } catch {
        // Read leniently below.
    }
    const reader = new Reader(trimmed);
    try {
        const value = reader.value(0);
        reader.space();
        if (reader.at !== trimmed.length) return FAIL;
        return { ok: true, value };
    } catch {
        return FAIL;
    }
}

/**
 * Where the JSON object or array that opens at `start` ends (the index after
 * its closer), or -1 when it does not close before `limit`. Quotes of either
 * kind are respected. Linear in the text read.
 */
export function balancedEnd(text: string, start: number, limit = text.length): number {
    const open = text[start];
    if (open !== "{" && open !== "[") return -1;
    let depth = 0;
    let quote: string | null = null;
    const stop = Math.min(limit, text.length);
    for (let at = start; at < stop; at++) {
        const char = text[at]!;
        if (quote) {
            if (char === "\\") at++;
            else if (char === quote) quote = null;
            continue;
        }
        if (char === '"' || char === "'") quote = char;
        else if (char === "{" || char === "[") {
            depth++;
            if (depth > JSON_DEPTH_MOST) return -1;
        } else if (char === "}" || char === "]") {
            depth--;
            if (depth === 0) return at + 1;
            if (depth < 0) return -1;
        }
    }
    return -1;
}

type Schema = Record<string, unknown>;

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

function typeMatches(type: string, value: unknown): boolean {
    switch (type) {
        case "string":
            return typeof value === "string";
        case "number":
            return typeof value === "number" && Number.isFinite(value);
        case "integer":
            return typeof value === "number" && Number.isInteger(value);
        case "boolean":
            return typeof value === "boolean";
        case "object":
            return isObject(value);
        case "array":
            return Array.isArray(value);
        case "null":
            return value === null;
        default:
            // A type this reader does not know is not a reason to refuse.
            return true;
    }
}

function equal(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    try {
        return JSON.stringify(a) === JSON.stringify(b);
    } catch {
        return false;
    }
}

/** Whether `value` is what `schema` describes, for the keywords tool
 *  schemas use. A schema that is not an object (`true`, missing) allows
 *  anything. */
export function matchesSchema(value: unknown, schema: unknown, depth = 0): boolean {
    if (depth > JSON_DEPTH_MOST) return false;
    if (schema === false) return false;
    if (!isObject(schema)) return true;
    const s = schema as Schema;
    if (s.nullable === true && value === null) return true;
    if (s.type !== undefined) {
        const types = Array.isArray(s.type) ? s.type : [s.type];
        if (!types.some((type) => typeof type === "string" && typeMatches(type, value))) return false;
    }
    if (Array.isArray(s.enum) && !s.enum.some((entry) => equal(entry, value))) return false;
    if ("const" in s && !equal(s.const, value)) return false;
    if (Array.isArray(s.allOf) && !s.allOf.every((part) => matchesSchema(value, part, depth + 1))) return false;
    if (Array.isArray(s.anyOf) && !s.anyOf.some((part) => matchesSchema(value, part, depth + 1))) return false;
    if (Array.isArray(s.oneOf) && !s.oneOf.some((part) => matchesSchema(value, part, depth + 1))) return false;
    if (isObject(value)) {
        const properties = isObject(s.properties) ? s.properties : {};
        if (Array.isArray(s.required)) {
            for (const key of s.required) {
                if (typeof key === "string" && !(key in value)) return false;
            }
        }
        for (const [key, entry] of Object.entries(value)) {
            if (key in properties) {
                if (!matchesSchema(entry, properties[key], depth + 1)) return false;
            } else if (s.additionalProperties === false) {
                return false;
            } else if (isObject(s.additionalProperties) && !matchesSchema(entry, s.additionalProperties, depth + 1)) {
                return false;
            }
        }
    }
    if (Array.isArray(value) && s.items !== undefined && !Array.isArray(s.items)) {
        if (!value.every((entry) => matchesSchema(entry, s.items, depth + 1))) return false;
    }
    return true;
}

/** The property schema of `key` in an object schema, or undefined. */
export function propertySchema(schema: unknown, key: string): unknown {
    if (!isObject(schema) || !isObject(schema.properties)) return undefined;
    return (schema.properties as Record<string, unknown>)[key];
}

/**
 * A parameter written as text (`<parameter name="limit">5</parameter>`) as
 * the value its schema wants: a number, a boolean, an object or array read as
 * JSON, and otherwise the text itself. One newline either side is the
 * template's, not the value's.
 */
export function valueForSchema(raw: string, schema: unknown): unknown {
    const text = raw.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
    const types = isObject(schema)
        ? Array.isArray(schema.type)
            ? (schema.type as unknown[])
            : schema.type === undefined
              ? []
              : [schema.type]
        : [];
    const wantsString = types.length === 0 ? false : types.includes("string");
    if (wantsString && types.length === 1) return text;
    const trimmed = text.trim();
    if (types.length === 0 && !/^[[{"\d-]|^(?:true|false|null)$/.test(trimmed)) return text;
    const parsed = parseLenientJson(trimmed);
    if (parsed.ok && (types.length === 0 || types.some((type) => typeof type === "string" && typeMatches(type, parsed.value)))) {
        return parsed.value;
    }
    return text;
}
