/**
 * Feature flags of the apps deployed here: a value an app asks for while it
 * runs, so turning something on, or on for a tenth of the people, needs no
 * deploy. Shared by the form, the server and the endpoint apps read.
 */

import { z } from "zod";

export const APP_FLAG_TYPES = ["boolean", "string", "number", "json"] as const;
export type AppFlagType = (typeof APP_FLAG_TYPES)[number];

export const FLAG_OPERATORS = [
    "is",
    "isNot",
    "contains",
    "startsWith",
    "endsWith",
    "gt",
    "gte",
    "lt",
    "lte",
    "exists",
    "missing"
] as const;
export type FlagOperator = (typeof FLAG_OPERATORS)[number];

/** Those that compare against nothing typed. */
export const VALUELESS_OPERATORS: readonly FlagOperator[] = ["exists", "missing"];
const NUMERIC_OPERATORS: readonly FlagOperator[] = ["gt", "gte", "lt", "lte"];

export const MAX_APP_FLAGS = 300;
export const MAX_FLAG_VARIANTS = 10;
export const MAX_FLAG_RULES = 20;
export const MAX_FLAG_CONDITIONS = 10;
const MAX_VALUES = 100;
const MAX_VALUE_CHARS = 8_000;
/** What one flag may weigh stored: every environment of it included. */
const MAX_DEFINITION_CHARS = 64_000;

export const appFlagKeySchema = z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/, "key");

const variantNameSchema = z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,39}$/, "variant");

const variantValueSchema = z.unknown().superRefine((value, context) => {
    const text = JSON.stringify(value);
    if (text === undefined || text.length > MAX_VALUE_CHARS)
        context.addIssue({ code: z.ZodIssueCode.custom, message: "value" });
});

export const flagVariantSchema = z.object({ name: variantNameSchema, value: variantValueSchema });
export type FlagVariant = z.infer<typeof flagVariantSchema>;

/** Who gets what, in percent. One entry of 100 is "everybody gets this". */
export const flagSplitSchema = z
    .array(z.object({ variant: variantNameSchema, percent: z.number().min(0).max(100) }))
    .min(1)
    .max(MAX_FLAG_VARIANTS)
    .refine(
        (split) => Math.abs(split.reduce((sum, part) => sum + part.percent, 0) - 100) < 0.001,
        "percent"
    );
export type FlagSplit = z.infer<typeof flagSplitSchema>;

export const flagConditionSchema = z
    .object({
        attribute: z.string().trim().min(1, "attribute").max(100),
        operator: z.enum(FLAG_OPERATORS),
        values: z.array(z.string().trim().min(1).max(500)).max(MAX_VALUES).default([])
    })
    .superRefine((condition, context) => {
        if (VALUELESS_OPERATORS.includes(condition.operator)) return;
        const fine =
            condition.values.length > 0 &&
            (!NUMERIC_OPERATORS.includes(condition.operator) ||
                condition.values.every((value) => Number.isFinite(Number(value))));
        if (!fine) context.addIssue({ code: z.ZodIssueCode.custom, message: "values" });
    });
export type FlagCondition = z.infer<typeof flagConditionSchema>;

export const flagRuleSchema = z.object({
    /** Every one of them has to hold. */
    conditions: z.array(flagConditionSchema).min(1).max(MAX_FLAG_CONDITIONS),
    serve: flagSplitSchema
});
export type FlagRule = z.infer<typeof flagRuleSchema>;

/** What a flag does in one place: everywhere, or one environment of its own. */
export const flagStateSchema = z.object({
    enabled: z.boolean(),
    /** Served while it is off. */
    off: variantNameSchema,
    /** The first rule that holds decides. */
    rules: z.array(flagRuleSchema).max(MAX_FLAG_RULES),
    /** Served when no rule holds. */
    serve: flagSplitSchema
});
export type FlagState = z.infer<typeof flagStateSchema>;

function fits(type: AppFlagType, value: unknown): boolean {
    if (type === "json") return typeof value === "object" && value !== null;
    return typeof value === type && (type !== "number" || Number.isFinite(value));
}

export const flagDefinitionSchema = z
    .object({
        type: z.enum(APP_FLAG_TYPES),
        variants: z.array(flagVariantSchema).min(1).max(MAX_FLAG_VARIANTS),
        everywhere: flagStateSchema,
        /** By environment id. One with nothing here does what `everywhere` says. */
        environments: z.record(z.string().uuid(), flagStateSchema).default({})
    })
    .superRefine((definition, context) => {
        const refuse = (message: string) =>
            context.addIssue({ code: z.ZodIssueCode.custom, message });
        const names = new Set(definition.variants.map((variant) => variant.name));
        if (names.size !== definition.variants.length) refuse("variantTwice");
        if (definition.variants.some((variant) => !fits(definition.type, variant.value)))
            refuse("value");
        for (const state of [definition.everywhere, ...Object.values(definition.environments)]) {
            const served = [state.serve, ...state.rules.map((rule) => rule.serve)].flat();
            if ([state.off, ...served.map((part) => part.variant)].some((name) => !names.has(name)))
                refuse("unknownVariant");
        }
        if (JSON.stringify(definition).length > MAX_DEFINITION_CHARS) refuse("size");
    });
export type FlagDefinition = z.infer<typeof flagDefinitionSchema>;

export const appFlagInputSchema = z.object({
    projectId: z.string().uuid(),
    /** Absent on a new one. */
    id: z.string().uuid().optional(),
    /** The one being changed, as it was read: a change made meanwhile is not lost. */
    revision: z.number().int().min(0).optional(),
    key: appFlagKeySchema,
    description: z.string().trim().max(300).default(""),
    /** Whether code in a browser or a phone may read it. */
    clientVisible: z.boolean(),
    definition: flagDefinitionSchema
});
export type AppFlagInput = z.infer<typeof appFlagInputSchema>;

/** The two values of a yes or no flag, which nobody has to type. */
export const BOOLEAN_VARIANTS: FlagVariant[] = [
    { name: "on", value: true },
    { name: "off", value: false }
];

/** What a flag does in an environment. */
export function flagStateIn(definition: FlagDefinition, environmentId: string | null): FlagState {
    return (environmentId && definition.environments[environmentId]) || definition.everywhere;
}

/**
 * The same flag turned on or off: in one environment, which then keeps settings
 * of its own, or everywhere, which turns every environment with it.
 */
export function flagSwitched(
    definition: FlagDefinition,
    environmentId: string | null,
    enabled: boolean
): FlagDefinition {
    if (environmentId) {
        const state = { ...flagStateIn(definition, environmentId), enabled };
        return {
            ...definition,
            environments: { ...definition.environments, [environmentId]: state }
        };
    }
    const own = Object.entries(definition.environments);
    return {
        ...definition,
        everywhere: { ...definition.everywhere, enabled },
        environments: Object.fromEntries(own.map(([id, state]) => [id, { ...state, enabled }]))
    };
}

/** What an app says about who is asking. */
export const flagContextSchema = z
    .record(z.string().max(200), z.unknown())
    .refine((context) => Object.keys(context).length <= 200, "size");
export type FlagContext = z.infer<typeof flagContextSchema>;
