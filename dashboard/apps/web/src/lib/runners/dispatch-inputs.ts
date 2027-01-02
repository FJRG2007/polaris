/**
 * The inputs a workflow asks for when it is run by hand, read from its file and
 * checked the same way in the browser and on the server. The file is somebody
 * else's text: anything not understood is left out rather than guessed.
 */

import { z } from "zod";
import { parse } from "yaml";

export const INPUT_TYPES = ["string", "boolean", "choice", "number", "environment"] as const;

export interface DispatchInput {
    readonly name: string;
    readonly type: (typeof INPUT_TYPES)[number];
    readonly description: string;
    readonly required: boolean;
    readonly fallback: string;
    readonly options: readonly string[];
}

const scalar = z.union([z.string(), z.number(), z.boolean()]).transform(String);
const inputSchema = z.object({
    type: z.enum(INPUT_TYPES).catch("string"),
    description: scalar.catch(""),
    required: z.boolean().catch(false),
    default: scalar.catch(""),
    options: z.array(scalar).catch([])
});

/** The inputs of `on.workflow_dispatch`, or null when the file cannot be run by
 *  hand. */
export function parseDispatchInputs(text: string): DispatchInput[] | null {
    let document: unknown;
    try {
        document = parse(text, { maxAliasCount: 100 });
    } catch {
        return null;
    }
    const on = (document as { on?: unknown } | null)?.on;
    if (on === "workflow_dispatch" || (Array.isArray(on) && on.includes("workflow_dispatch"))) return [];
    if (!on || typeof on !== "object" || !("workflow_dispatch" in on)) return null;
    const inputs = (on as { workflow_dispatch?: { inputs?: unknown } | null }).workflow_dispatch?.inputs;
    if (!inputs || typeof inputs !== "object") return [];
    // GitHub takes no more than 25.
    return Object.entries(inputs)
        .slice(0, 25)
        .map(([name, raw]) => {
            const input = inputSchema.parse(raw && typeof raw === "object" ? raw : {});
            return {
                name,
                type: input.type,
                description: input.description,
                required: input.required,
                fallback: input.default,
                options: input.options
            };
        });
}

export type InputError = "required" | "number" | "boolean" | "choice" | "unknown";

/** What is wrong with each value, by input name. Empty when it can be sent. */
export function checkInputs(
    inputs: readonly DispatchInput[],
    values: Readonly<Record<string, string>>,
    environments: readonly string[] | null
): Record<string, InputError> {
    const errors = new Map<string, InputError>();
    const names = new Set(inputs.map((input) => input.name));
    for (const name of Object.keys(values)) if (!names.has(name)) errors.set(name, "unknown");
    for (const input of inputs) {
        const value = (Object.hasOwn(values, input.name) ? values[input.name]! : input.fallback).trim();
        if (!value) {
            if (input.required) errors.set(input.name, "required");
        } else if (input.type === "number" && !Number.isFinite(Number(value))) errors.set(input.name, "number");
        else if (input.type === "boolean" && value !== "true" && value !== "false") errors.set(input.name, "boolean");
        else if (input.type === "choice" && !input.options.includes(value)) errors.set(input.name, "choice");
        else if (input.type === "environment" && environments && !environments.includes(value)) {
            errors.set(input.name, "choice");
        }
    }
    return Object.fromEntries(errors);
}
