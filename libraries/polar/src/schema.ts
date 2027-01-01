/**
 * Schemas for structured output and tool arguments: a JSON Schema, or any
 * Standard Schema (standardschema.dev), checked here without depending on a
 * validation library.
 */

export type JsonSchema = Record<string, unknown>;

export interface StandardSchema<Output = unknown> {
    readonly "~standard": {
        readonly validate: (value: unknown) => unknown;
        readonly types?: { readonly output: Output; } | undefined;
        readonly jsonSchema?: { input(options: { target: string; }): JsonSchema; } | undefined;
    };
}

export type Schema = JsonSchema | StandardSchema;

export type Infer<S> = S extends StandardSchema<infer Output> ? Output : unknown;

export type Checked = { ok: true; value: unknown; } | { ok: false; issues: string[]; };

export function isStandard(schema: unknown): schema is StandardSchema {
    return (typeof schema === "object" || typeof schema === "function") && schema !== null && "~standard" in schema;
}

/** The JSON Schema to tell the model about, when one can be had. */
export function jsonSchemaOf(schema: Schema): JsonSchema | undefined {
    if (!isStandard(schema)) return schema;
    return schema["~standard"].jsonSchema?.input({ target: "draft-2020-12" });
}

export async function check(schema: Schema, value: unknown): Promise<Checked> {
    if (isStandard(schema)) {
        const result = (await schema["~standard"].validate(value)) as {
            value?: unknown;
            issues?: readonly { message: string; path?: readonly unknown[]; }[];
        };
        if (!result.issues) return { ok: true, value: result.value };
        return {
            ok: false,
            issues: result.issues.map((issue) => {
                const path = (issue.path ?? [])
                    .map((part) => String(typeof part === "object" && part ? (part as { key: unknown; }).key : part))
                    .join(".");
                return path ? `${path}: ${issue.message}` : issue.message;
            })
        };
    }
    const issues: string[] = [];
    walk(schema, schema, value, "$", issues, 0);
    return issues.length === 0 ? { ok: true, value } : { ok: false, issues };
}

const MOST_ISSUES = 20;
const MOST_DEPTH = 64;

const typeOf = (value: unknown): string =>
    value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;

const fits = (type: string, value: unknown): boolean =>
    typeOf(value) === type || (type === "number" && typeOf(value) === "integer");

function same(left: unknown, right: unknown): boolean {
    if (left === right) return true;
    if (typeof left !== "object" || typeof right !== "object" || !left || !right) return false;
    const keys = Object.keys(left);
    return (
        Array.isArray(left) === Array.isArray(right) &&
        keys.length === Object.keys(right).length &&
        keys.every((key) => same((left as JsonSchema)[key], (right as JsonSchema)[key]))
    );
}

/** The common keywords of JSON Schema; one it does not know is not enforced. */
function walk(root: JsonSchema, schema: unknown, value: unknown, path: string, issues: string[], depth: number): void {
    if (issues.length >= MOST_ISSUES) return;
    if (schema === false) return void issues.push(`${path}: not allowed`);
    if (typeof schema !== "object" || schema === null) return;
    if (depth > MOST_DEPTH) return void issues.push(`${path}: nested too deeply`);
    const rule = schema as Record<string, any>;
    const add = (message: string) => issues.push(`${path}: ${message}`);
    const child = (next: unknown, item: unknown, at: string) => walk(root, next, item, at, issues, depth + 1);
    const passes = (next: unknown): boolean => {
        const own: string[] = [];
        walk(root, next, value, path, own, depth + 1);
        return own.length === 0;
    };

    if (typeof rule.$ref === "string" && rule.$ref.startsWith("#/")) {
        const target = rule.$ref
            .slice(2)
            .split("/")
            .reduce((node: any, key: string) => node?.[key], root);
        child(target, value, path);
    }
    if (rule.nullable === true && value === null) return;
    if (rule.type !== undefined) {
        const types: string[] = Array.isArray(rule.type) ? rule.type : [rule.type];
        if (!types.some((type) => fits(type, value))) return void add(`expected ${types.join(" or ")}`);
    }
    if (rule.const !== undefined && !same(rule.const, value)) add(`expected ${JSON.stringify(rule.const)}`);
    if (Array.isArray(rule.enum) && !rule.enum.some((option: unknown) => same(option, value))) {
        add(`expected one of ${JSON.stringify(rule.enum)}`);
    }
    for (const part of rule.allOf ?? []) child(part, value, path);
    if (rule.anyOf && !rule.anyOf.some(passes)) add("matches none of anyOf");
    if (rule.oneOf && rule.oneOf.filter(passes).length !== 1) add("must match exactly one of oneOf");

    if (typeof value === "string") {
        if (value.length < (rule.minLength ?? 0)) add(`shorter than ${rule.minLength}`);
        if (value.length > (rule.maxLength ?? Infinity)) add(`longer than ${rule.maxLength}`);
        if (rule.pattern !== undefined && !new RegExp(rule.pattern, "u").test(value)) add("does not match pattern");
    } else if (typeof value === "number") {
        if (value < (rule.minimum ?? -Infinity)) add(`less than ${rule.minimum}`);
        if (value > (rule.maximum ?? Infinity)) add(`more than ${rule.maximum}`);
        if (typeof rule.exclusiveMinimum === "number" && value <= rule.exclusiveMinimum) add("too small");
        if (typeof rule.exclusiveMaximum === "number" && value >= rule.exclusiveMaximum) add("too large");
    } else if (Array.isArray(value)) {
        if (value.length < (rule.minItems ?? 0)) add(`fewer than ${rule.minItems} items`);
        if (value.length > (rule.maxItems ?? Infinity)) add(`more than ${rule.maxItems} items`);
        if (rule.items !== undefined) value.forEach((item, index) => child(rule.items, item, `${path}[${index}]`));
    } else if (typeof value === "object" && value !== null) {
        const record = value as Record<string, unknown>;
        const properties: Record<string, unknown> = rule.properties ?? {};
        for (const name of rule.required ?? []) {
            if (!Object.hasOwn(record, name)) issues.push(`${path}.${name}: required`);
        }
        for (const [name, item] of Object.entries(record)) {
            if (Object.hasOwn(properties, name)) child(properties[name], item, `${path}.${name}`);
            else if (rule.additionalProperties !== undefined) child(rule.additionalProperties, item, `${path}.${name}`);
        }
    }
}

/** The JSON a model wrote, with or without a code fence around it. */
export function parseJson(text: string): Checked {
    const trimmed = text.trim();
    const fenced = /^```[a-z]*\s*([\s\S]*?)\s*```$/i.exec(trimmed);
    try {
        return { ok: true, value: JSON.parse(fenced ? fenced[1]! : trimmed) };
    } catch {
        return { ok: false, issues: ["$: the answer is not valid JSON"] };
    }
}
