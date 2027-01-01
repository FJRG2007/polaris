/**
 * What a Polar chat shows, per person: tokens and estimated cost under each
 * answer, the context bar above the composer, and whether a turn that would
 * fill the model's window compacts the chat first, and whether a suggested
 * next message follows each answer, and whether opening Polar brings back
 * the last chat, and whether a Code session suggests the next message after
 * each turn. Every one but "reopen the last chat" is on until the person turns it off,
 * and the defaults live here so an install whose database has no row yet
 * behaves the same. Client-safe.
 */

import { polarNoticesSchema } from "@/lib/polar/notice-choice";
import { z } from "zod";
import { sessionEngineSchema } from "@/lib/polar/native/engine-choice";
import { PAYERS } from "@/lib/polar/shared";
import { transcriptionChoiceSchema } from "@/lib/polar/transcription";
import { codeThemeSchema } from "@/lib/polar/code-theme";
import { CODE_STEP_VIEWS } from "@/lib/polar/code-steps";
import { agentsAtOnceSchema, workflowSizeSchema } from "@/lib/polar/subagents/sizing";

export const POLAR_DISPLAY_KEYS = [
    "showTokens",
    "showCost",
    "showContextBar",
    "autoCompact",
    "suggestions",
    "reopenLastChat",
    "codeSuggestions"
] as const;

export type PolarDisplayKey = (typeof POLAR_DISPLAY_KEYS)[number];

export type PolarDisplay = Record<PolarDisplayKey, boolean>;

export const POLAR_DISPLAY_DEFAULTS: PolarDisplay = {
    showTokens: true,
    showCost: true,
    showContextBar: true,
    autoCompact: true,
    suggestions: true,
    reopenLastChat: false,
    codeSuggestions: true
};

/** A stored or cached value read whole: anything missing or not a boolean
 *  falls back to its default. */
export function displayOf(value: unknown): PolarDisplay {
    const source = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
    const display = { ...POLAR_DISPLAY_DEFAULTS };
    for (const key of POLAR_DISPLAY_KEYS) {
        if (typeof source[key] === "boolean") display[key] = source[key];
    }
    return display;
}

/**
 * The model Polar's small jobs - thread titles and the suggested next message
 * - are written with. Null is Automatic: the fastest model the person can use.
 */
export const polarHelperModelSchema = z
    .object({
        provider: z.string().trim().min(1).max(64),
        model: z.string().trim().min(1).max(200),
        payer: z.enum(PAYERS).nullable().default(null)
    })
    .strict();

export type PolarHelperModel = z.infer<typeof polarHelperModelSchema>;

/** A stored helper model read whole: anything unreadable is Automatic. */
export function helperModelOf(value: unknown): PolarHelperModel | null {
    const parsed = polarHelperModelSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

/** Longest writing context a person keeps, in characters. */
export const WRITING_CONTEXT_MAX = 4_000;
/** Most skills a rewrite follows at once. */
export const WRITING_SKILLS_MAX = 5;

/** A change to Polar's settings: any of the display switches, memory, the
 *  dictation model, the suggested next message, the helper model, and what
 *  "Improve" writes with (its model, the writer's context and skills). */
export const polarPreferencesPatchSchema = z
    .object({
        memory: z.boolean().optional(),
        tourSeen: z.boolean().optional(),
        /** When Polar tells the person (`notice-choice.ts`). */
        notices: polarNoticesSchema.optional(),
        suggestions: z.boolean().optional(),
        helperModel: polarHelperModelSchema.nullable().optional(),
        improveModel: polarHelperModelSchema.nullable().optional(),
        writingContext: z.string().trim().max(WRITING_CONTEXT_MAX).optional(),
        writingSkills: z
            .array(z.string().trim().min(1).max(100))
            .max(WRITING_SKILLS_MAX)
            .transform((names) => [...new Set(names)])
            .optional(),
        showTokens: z.boolean().optional(),
        showCost: z.boolean().optional(),
        showContextBar: z.boolean().optional(),
        autoCompact: z.boolean().optional(),
        reopenLastChat: z.boolean().optional(),
        /** Whether Code suggests the next message after a turn (`code-suggestion.ts`). */
        codeSuggestions: z.boolean().optional(),
        /** The mic menu's model, `provider/model`; null goes back to the default. */
        transcriptionModel: transcriptionChoiceSchema.nullable().optional(),
        /** The engine Code sessions run on; null is Automatic. */
        sessionEngine: sessionEngineSchema.nullable().optional(),
        /** The colors Polar Code paints code and diffs in (`code-theme.ts`). */
        codeTheme: codeThemeSchema.optional(),
        /** How Code shows the agent's steps (`code-steps.ts`). */
        codeSteps: z.enum(CODE_STEP_VIEWS).optional(),
        /** How many subagents a split task aims for (`sizing.ts`); null is the default. */
        workflowSize: workflowSizeSchema.nullable().optional(),
        /** Most subagents running at once; null is the default. */
        maxConcurrentAgents: agentsAtOnceSchema.nullable().optional()
    })
    .strict()
    .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
        message: "empty"
    });

export type PolarPreferencesPatch = z.infer<typeof polarPreferencesPatchSchema>;
