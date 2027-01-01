/**
 * The expression language of workflow files: what stands inside `${{ }}` and
 * `if:`. A real lexer, parser and evaluator - nothing is ever handed to
 * JavaScript to run.
 *
 * Anything not understood throws, so a run is refused rather than guessed at.
 */

export type Value = null | boolean | number | string | Value[] | { [key: string]: Value };

export interface Status {
    /** A step or needed job before this one failed. */
    readonly failed: boolean;
    readonly cancelled: boolean;
}

export interface Context {
    /** The top-level contexts: github, env, vars, needs, matrix, steps... */
    readonly values: Readonly<Record<string, Value>>;
    readonly status?: Status;
}

export class ExpressionError extends Error {}

const MAX_LENGTH = 21_000;
const MAX_DEPTH = 100;

type Token = { kind: "num"; value: number } | { kind: "str" | "name" | "punct"; value: string };

const TOKEN =
    /\s+|'((?:[^']|'')*)'|(-?(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?))(?![A-Za-z0-9_])|([A-Za-z_][A-Za-z0-9_-]*)|(==|!=|<=|>=|&&|\|\||[()[\].,!<>*])/y;

function lex(source: string): Token[] {
    const tokens: Token[] = [];
    TOKEN.lastIndex = 0;
    while (TOKEN.lastIndex < source.length) {
        const at = TOKEN.lastIndex;
        const match = TOKEN.exec(source);
        if (!match) throw new ExpressionError(`Unexpected character at ${at}`);
        const [, str, num, name, punct] = match;
        if (str !== undefined) tokens.push({ kind: "str", value: str.replace(/''/g, "'") });
        else if (num !== undefined) {
            const negative = num.startsWith("-");
            const value = Number(negative ? num.slice(1) : num);
            tokens.push({ kind: "num", value: negative ? -value : value });
        } else if (name !== undefined) tokens.push({ kind: "name", value: name });
        else if (punct !== undefined) tokens.push({ kind: "punct", value: punct });
    }
    return tokens;
}

type Node =
    | { type: "literal"; value: Value }
    | { type: "context"; name: string }
    | { type: "index"; of: Node; key: Node }
    | { type: "filter"; of: Node }
    | { type: "call"; name: string; args: Node[] }
    | { type: "not"; of: Node }
    | { type: "binary"; op: string; left: Node; right: Node };

/** Loosest first. */
const LEVELS = [["||"], ["&&"], ["==", "!="], ["<", "<=", ">", ">="]];
const LITERALS: Record<string, Value> = { null: null, true: true, false: false };

function parse(source: string): Node {
    if (source.length > MAX_LENGTH) throw new ExpressionError("Expression is too long");
    const tokens = lex(source);
    let at = 0;
    let depth = 0;
    const peek = (punct: string) => {
        const token = tokens[at];
        return token?.kind === "punct" && token.value === punct;
    };
    const take = (punct: string) => {
        if (!peek(punct)) throw new ExpressionError(`Expected ${punct}`);
        at++;
    };
    const eat = (punct: string) => {
        if (!peek(punct)) return false;
        at++;
        return true;
    };

    function binary(level: number): Node {
        const ops = LEVELS[level];
        if (!ops) return unary();
        let left = binary(level + 1);
        for (;;) {
            const op = ops.find(peek);
            if (!op) return left;
            at++;
            left = { type: "binary", op, left, right: binary(level + 1) };
        }
    }

    function unary(): Node {
        if (++depth > MAX_DEPTH) throw new ExpressionError("Expression is nested too deeply");
        const node: Node = eat("!") ? { type: "not", of: unary() } : postfix();
        depth--;
        return node;
    }

    function postfix(): Node {
        let node = primary();
        for (;;) {
            if (eat(".")) {
                if (eat("*")) node = { type: "filter", of: node };
                else {
                    const token = tokens[at++];
                    if (token?.kind !== "name") throw new ExpressionError("Expected a property name");
                    node = { type: "index", of: node, key: { type: "literal", value: token.value } };
                }
            } else if (eat("[")) {
                if (eat("*")) node = { type: "filter", of: node };
                else node = { type: "index", of: node, key: binary(0) };
                take("]");
            } else return node;
        }
    }

    function primary(): Node {
        const token = tokens[at++];
        if (!token) throw new ExpressionError("Unexpected end of expression");
        if (token.kind === "num" || token.kind === "str") return { type: "literal", value: token.value };
        if (token.kind === "punct") {
            if (token.value !== "(") throw new ExpressionError(`Unexpected ${token.value}`);
            const inner = binary(0);
            take(")");
            return inner;
        }
        if (eat("(")) {
            const args: Node[] = [];
            if (!eat(")")) {
                do args.push(binary(0));
                while (eat(","));
                take(")");
            }
            return { type: "call", name: token.value.toLowerCase(), args };
        }
        return Object.hasOwn(LITERALS, token.value)
            ? { type: "literal", value: LITERALS[token.value] ?? null }
            : { type: "context", name: token.value };
    }

    const node = binary(0);
    if (at < tokens.length) throw new ExpressionError("Unexpected text after the expression");
    return node;
}

export function truthy(value: Value): boolean {
    return !(value === null || value === false || value === 0 || value === "" || Number.isNaN(value));
}

function toNumber(value: Value): number {
    if (value === null) return 0;
    if (typeof value === "boolean" || typeof value === "number") return Number(value);
    if (typeof value === "string") return value.trim() === "" ? 0 : Number(value.trim());
    return Number.NaN;
}

export function toText(value: Value): string {
    if (value === null) return "";
    if (typeof value !== "object") return String(value);
    return Array.isArray(value) ? "Array" : "Object";
}

function equal(left: Value, right: Value): boolean {
    if (typeof left === "string" && typeof right === "string") return left.toUpperCase() === right.toUpperCase();
    if (left !== null && typeof left === "object" && right !== null && typeof right === "object") return left === right;
    if (left === null && right === null) return true;
    if (typeof left === typeof right && left !== null && right !== null) return left === right;
    return toNumber(left) === toNumber(right);
}

function order(op: string, left: Value, right: Value): boolean {
    let a: number;
    let b: number;
    if (typeof left === "string" && typeof right === "string") {
        const x = left.toUpperCase();
        const y = right.toUpperCase();
        a = x === y ? 0 : x < y ? -1 : 1;
        b = 0;
    } else {
        a = toNumber(left);
        b = toNumber(right);
    }
    return op === "<" ? a < b : op === "<=" ? a <= b : op === ">" ? a > b : a >= b;
}

const record = (value: Value): value is { [key: string]: Value } =>
    value !== null && typeof value === "object" && !Array.isArray(value);

/** Own keys only, matched without case, as the language reads them. */
function property(of: Value, key: Value): Value {
    if (Array.isArray(of)) {
        const index = typeof key === "number" ? key : Number.NaN;
        return Number.isInteger(index) ? (of[index] ?? null) : null;
    }
    if (!record(of) || typeof key !== "string") return null;
    const found = Object.hasOwn(of, key)
        ? key
        : Object.keys(of).find((name) => name.toLowerCase() === key.toLowerCase());
    return found === undefined ? null : (of[found] ?? null);
}

function format(pattern: string, args: readonly Value[]): string {
    return pattern.replace(/\{\{|\}\}|\{(\d+)\}|[{}]/g, (match, index: string | undefined) => {
        if (match === "{{") return "{";
        if (match === "}}") return "}";
        const value = index === undefined ? undefined : args[Number(index)];
        if (value === undefined) throw new ExpressionError("Bad format string");
        return toText(value);
    });
}

const STATUS_FUNCTIONS = new Set(["success", "failure", "always", "cancelled"]);
const ARITY: Record<string, [number, number]> = {
    success: [0, 0],
    failure: [0, 0],
    always: [0, 0],
    cancelled: [0, 0],
    contains: [2, 2],
    startswith: [2, 2],
    endswith: [2, 2],
    format: [1, 255],
    join: [1, 2],
    tojson: [1, 1],
    fromjson: [1, 1]
};

function call(name: string, args: Value[], context: Context): Value {
    const arity = Object.hasOwn(ARITY, name) ? ARITY[name] : undefined;
    if (!arity) throw new ExpressionError(`Unsupported function: ${name}`);
    if (args.length < arity[0] || args.length > arity[1]) throw new ExpressionError(`Wrong arguments for ${name}`);
    const [first = null, second = null] = args;
    const lower = (value: Value) => toText(value).toLowerCase();
    if (STATUS_FUNCTIONS.has(name)) {
        const status = context.status;
        if (!status) throw new ExpressionError(`${name}() is only allowed in a condition`);
        if (name === "always") return true;
        if (name === "cancelled") return status.cancelled;
        if (name === "failure") return status.failed && !status.cancelled;
        return !status.failed && !status.cancelled;
    }
    switch (name) {
        case "contains":
            return Array.isArray(first)
                ? first.some((item) => equal(item, second))
                : lower(first).includes(lower(second));
        case "startswith":
            return lower(first).startsWith(lower(second));
        case "endswith":
            return lower(first).endsWith(lower(second));
        case "format":
            return format(toText(first), args.slice(1));
        case "join": {
            const separator = args.length > 1 ? toText(second) : ",";
            return Array.isArray(first) ? first.map(toText).join(separator) : toText(first);
        }
        case "tojson":
            return JSON.stringify(first, null, 2);
        default:
            try {
                return JSON.parse(toText(first)) as Value;
            } catch {
                throw new ExpressionError("fromJSON was given text that is not JSON");
            }
    }
}

function run(node: Node, context: Context): Value {
    switch (node.type) {
        case "literal":
            return node.value;
        case "context": {
            const known = Object.keys(context.values).find((key) => key.toLowerCase() === node.name.toLowerCase());
            if (known === undefined) throw new ExpressionError(`Unknown context: ${node.name}`);
            return context.values[known] ?? null;
        }
        case "index": {
            const of = run(node.of, context);
            const key = run(node.key, context);
            // After a filter, a property is read from every item.
            if (node.of.type === "filter" && Array.isArray(of) && typeof key === "string") {
                return of.map((item) => property(item, key)).filter((item) => item !== null);
            }
            return property(of, key);
        }
        case "filter": {
            const of = run(node.of, context);
            return Array.isArray(of) ? of : record(of) ? Object.values(of) : [];
        }
        case "call":
            return call(
                node.name,
                node.args.map((arg) => run(arg, context)),
                context
            );
        case "not":
            return !truthy(run(node.of, context));
        case "binary": {
            const left = run(node.left, context);
            if (node.op === "&&") return truthy(left) ? run(node.right, context) : left;
            if (node.op === "||") return truthy(left) ? left : run(node.right, context);
            const right = run(node.right, context);
            if (node.op === "==") return equal(left, right);
            if (node.op === "!=") return !equal(left, right);
            return order(node.op, left, right);
        }
    }
}

export const evaluate = (source: string, context: Context): Value => run(parse(source), context);

/** The `${{ }}` holes of a string; a `}}` inside quotes does not close one. */
export const HOLE = /\$\{\{((?:'(?:[^']|'')*'|(?!\}\}).)*)\}\}/gs;

/** A string of a workflow with its `${{ }}` filled in. One that is a single
 *  expression keeps that expression's type. */
export function interpolate(text: string, context: Context): Value {
    const holes = [...text.matchAll(HOLE)];
    const only = holes[0];
    if (holes.length === 1 && only && only[0] === text.trim()) return evaluate(only[1] ?? "", context);
    return text.replace(HOLE, (_, inner: string) => toText(evaluate(inner, context)));
}

const uses = (node: Node, names: ReadonlySet<string>): boolean => {
    if (node.type === "call") return names.has(node.name) || node.args.some((arg) => uses(arg, names));
    if (node.type === "binary") return uses(node.left, names) || uses(node.right, names);
    if (node.type === "index") return uses(node.of, names) || uses(node.key, names);
    if (node.type === "not" || node.type === "filter") return uses(node.of, names);
    return false;
};

/** Whether an expression decides on the job's status itself. Throws when it
 *  cannot be read. */
export const usesStatus = (source: string): boolean => uses(parse(source), STATUS_FUNCTIONS);

/** An `if:`. Without a status function of its own it also requires success. */
export function condition(text: string | undefined, context: Context & { status: Status }): boolean {
    const source = (text ?? "").trim().replace(/^\$\{\{([\s\S]*)\}\}$/, "$1");
    const succeeded = !context.status.failed && !context.status.cancelled;
    if (!source.trim()) return succeeded;
    const node = parse(source);
    return (uses(node, STATUS_FUNCTIONS) || succeeded) && truthy(run(node, context));
}
