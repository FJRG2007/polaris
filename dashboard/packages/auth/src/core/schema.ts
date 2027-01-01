/**
 * The request shapes the auth endpoints accept, as Standard Schemas whose
 * issues read exactly as installed Polaris has always answered a malformed
 * request:
 *
 * - A value of the wrong type is `Invalid input: expected <type>, received
 *   <type>`, the received type named as `typeof` names it, except `null`,
 *   `array` and `nan`.
 * - An address that is not one is `Invalid email address`.
 * - A required string left empty is `Too small: expected string to have >=1
 *   characters`.
 * - An object reports its fields in the order it declares them and drops
 *   fields it does not declare.
 *
 * The router prefixes each issue with where it is (`[body.email]`).
 */

import type { Schema } from "./endpoint.js";

interface Issue {
    readonly message: string;
    readonly path?: readonly PropertyKey[];
}

type Result<T> = { readonly value: T } | { readonly issues: readonly Issue[] };

export interface Rule<T = unknown> {
    /** Whether a missing value is accepted (and what it becomes). */
    readonly optional: boolean;
    readonly fill?: () => unknown;
    check(value: unknown): Result<T>;
}

/** How a received value is named. */
function typeName(value: unknown): string {
    if (typeof value === "number") {
        if (Number.isNaN(value)) return "NaN";
        return Number.isFinite(value) ? "number" : String(value);
    }
    if (value === null) return "null";
    if (Array.isArray(value)) return "array";
    if (typeof value === "object") {
        const prototype = Object.getPrototypeOf(value);
        if (prototype !== Object.prototype && "constructor" in value && value.constructor)
            return (value.constructor as { name: string }).name;
    }
    return typeof value;
}

function wrongType(expected: string, value: unknown): { issues: Issue[] } {
    return { issues: [{ message: `Invalid input: expected ${expected}, received ${typeName(value)}` }] };
}

/**
 * The address check every installed Polaris applies: dot-separated local
 * parts of `A-Za-z0-9_'+-`, the last character before `@` not `'`, and a
 * domain of labels ending in two or more letters.
 */
export const EMAIL_PATTERN =
    /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;

export function isEmail(value: unknown): boolean {
    return typeof value === "string" && EMAIL_PATTERN.test(value);
}

export const rules = {
    string(options: { nonEmpty?: boolean; message?: string } = {}): Rule<string> {
        return {
            optional: false,
            check(value) {
                if (typeof value !== "string")
                    return options.message
                        ? { issues: [{ message: options.message }] }
                        : wrongType("string", value);
                if (options.nonEmpty && value.length < 1)
                    return {
                        issues: [{ message: "Too small: expected string to have >=1 characters" }]
                    };
                return { value };
            }
        };
    },
    email(): Rule<string> {
        return {
            optional: false,
            check(value) {
                if (typeof value !== "string") return wrongType("string", value);
                if (!EMAIL_PATTERN.test(value))
                    return { issues: [{ message: "Invalid email address" }] };
                return { value };
            }
        };
    },
    oneOf<T extends string>(values: readonly T[]): Rule<T> {
        const expected = values.map((value) => `"${value}"`).join("|");
        return {
            optional: false,
            check: (value: unknown) =>
                values.includes(value as T)
                    ? { value: value as T }
                    : { issues: [{ message: `Invalid option: expected one of ${expected}` }] }
        };
    },
    boolean(): Rule<boolean> {
        return {
            optional: false,
            check: (value) =>
                typeof value === "boolean" ? { value } : wrongType("boolean", value)
        };
    },
    /** Anything at all. */
    any(): Rule {
        return { optional: true, check: (value) => ({ value }) };
    }
};

export function optional<T>(rule: Rule<T>, fill?: () => T): Rule<T | undefined> {
    return { ...rule, optional: true, fill };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (typeof value !== "object" || value === null) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

type Shape = Record<string, Rule>;

function checkObject(shape: Shape, value: unknown): Result<Record<string, unknown>> {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return wrongType("object", value);
    const input = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    const issues: Issue[] = [];
    for (const [key, rule] of Object.entries(shape)) {
        const held = input[key];
        if (held === undefined && rule.optional) {
            if (rule.fill) out[key] = rule.fill();
            else if (key in input) out[key] = undefined;
            continue;
        }
        const result = rule.check(held);
        if ("issues" in result) {
            for (const issue of result.issues)
                issues.push({ message: issue.message, path: [key, ...(issue.path ?? [])] });
        } else out[key] = result.value;
    }
    return issues.length ? { issues } : { value: out };
}

function standard<T>(check: (value: unknown) => Result<T>): Schema<T> {
    return { "~standard": { validate: (value: unknown) => check(value) as never } };
}

/** An object of the given fields. */
export function object(shape: Shape, options: { optional?: boolean } = {}): Schema {
    return standard<unknown>((value) =>
        value === undefined && options.optional ? { value: undefined } : checkObject(shape, value)
    );
}

/** Any object with string keys, kept whole. */
export function record(): Schema<Record<string, unknown>> {
    return standard<Record<string, unknown>>((value) =>
        isPlainObject(value) ? { value: { ...value } } : wrongType("record", value)
    );
}

/** An object of the given fields that also keeps every other field it carries. */
export function objectAndRecord(shape: Shape): Schema<Record<string, unknown>> {
    return standard<Record<string, unknown>>((value) => {
        const left = checkObject(shape, value);
        const right: Result<unknown> = isPlainObject(value)
            ? { value }
            : wrongType("record", value);
        const issues = [
            ...("issues" in left ? left.issues : []),
            ...("issues" in right ? right.issues : [])
        ];
        if (issues.length) return { issues };
        return { value: { ...(value as object), ...(left as { value: object }).value } };
    });
}
