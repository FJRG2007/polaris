/**
 * Polar's per-person settings as one row: memory on or off, what a chat shows
 * (`display.ts`), the model dictation hears with, whether a suggested next
 * message follows each answer, the model titles and suggestions are
 * written with, and what "Improve" writes with: its own model, the writer's
 * context and the skills it follows. No row means every default, and a stored helper model that no
 * longer reads is Automatic. Server-only.
 */

import { noticesOf, type PolarNotices } from "@/lib/polar/notice-choice";
import { Prisma, prisma } from "@polaris/db";
import { transcriptionChoiceSchema } from "@/lib/polar/transcription";
import { sessionEngineSchema } from "@/lib/polar/native/engine-choice";
import { codeThemeOf, type CodeTheme } from "@/lib/polar/code-theme";
import { codeStepViewOf, type CodeStepView } from "@/lib/polar/code-steps";
import { agentsAtOnceOf, workflowSizeOf, type WorkflowSize } from "@/lib/polar/subagents/sizing";
import {
    displayOf,
    helperModelOf,
    type PolarDisplay,
    type PolarHelperModel,
    type PolarPreferencesPatch
} from "@/lib/polar/display";

export interface PolarPreferences extends PolarDisplay {
    memory: boolean;
    /** The workbench's short tour has been shown. */
    tourSeen: boolean;
    /** When Polar tells them; a kind never chosen is absent. */
    notices: PolarNotices;
    /** `provider/model`, or null for the fastest model a key is held for. */
    transcriptionModel: string | null;
    /** Null is Automatic. */
    helperModel: PolarHelperModel | null;
    /** Null is the helper model. */
    improveModel: PolarHelperModel | null;
    writingContext: string;
    writingSkills: string[];
    /** The engine Code sessions run on; null is Automatic. */
    sessionEngine: string | null;
    /** The colors Polar Code paints code and diffs in. */
    codeTheme: CodeTheme;
    /** How Code shows the agent's steps; null until the person picks. */
    codeSteps: CodeStepView | null;
    /** The size guideline subagents are split by; null is the default (medium). */
    workflowSize: WorkflowSize | null;
    /** Most subagents running at once; null is the default. */
    maxConcurrentAgents: number | null;
}

const SELECTED = {
    memory: true,
    tourSeen: true,
    notices: true,
    suggestions: true,
    helperModel: true,
    improveModel: true,
    writingContext: true,
    writingSkills: true,
    showTokens: true,
    showCost: true,
    showContextBar: true,
    autoCompact: true,
    reopenLastChat: true,
    codeSuggestions: true,
    transcriptionModel: true,
    sessionEngine: true,
    codeTheme: true,
    codeSteps: true,
    workflowSize: true,
    maxConcurrentAgents: true
} as const;

/** A stored pick that still reads as one, or null. */
function transcriptionOf(row: { transcriptionModel?: unknown } | null): string | null {
    const parsed = transcriptionChoiceSchema.safeParse(row?.transcriptionModel);
    return parsed.success ? parsed.data : null;
}

export async function polarPreferences(userId: string): Promise<PolarPreferences> {
    const row = await prisma.polarPreference.findUnique({ where: { userId }, select: SELECTED });
    return preferencesOf(row);
}

/** A row read whole: anything missing or unreadable is its default. */
function preferencesOf(
    row: {
        memory?: unknown;
        tourSeen?: unknown;
        notices?: unknown;
        suggestions?: unknown;
        transcriptionModel?: unknown;
        helperModel?: unknown;
        improveModel?: unknown;
        writingContext?: unknown;
        writingSkills?: unknown;
        sessionEngine?: unknown;
        codeTheme?: unknown;
        codeSteps?: unknown;
        workflowSize?: unknown;
        maxConcurrentAgents?: unknown;
    } | null
): PolarPreferences {
    return {
        memory: typeof row?.memory === "boolean" ? row.memory : true,
        tourSeen: row?.tourSeen === true,
        notices: noticesOf(row?.notices),
        transcriptionModel: transcriptionOf(row),
        helperModel: helperModelOf(row?.helperModel),
        improveModel: helperModelOf(row?.improveModel),
        writingContext: typeof row?.writingContext === "string" ? row.writingContext : "",
        writingSkills: Array.isArray(row?.writingSkills)
            ? row.writingSkills.filter((name): name is string => typeof name === "string")
            : [],
        sessionEngine: sessionEngineSchema.safeParse(row?.sessionEngine).success ? (row?.sessionEngine as string) : null,
        codeTheme: codeThemeOf(row?.codeTheme),
        codeSteps: codeStepViewOf(row?.codeSteps),
        workflowSize: workflowSizeOf(row?.workflowSize),
        maxConcurrentAgents: agentsAtOnceOf(row?.maxConcurrentAgents),
        ...displayOf(row)
    };
}

/** Applies a change, owner-scoped by the key, and answers the whole result. */
export async function setPolarPreferences(
    userId: string,
    patch: PolarPreferencesPatch
): Promise<PolarPreferences> {
    const switches = Object.fromEntries(
        Object.entries(patch).filter(([, value]) => typeof value === "boolean")
    );
    const data = {
        ...switches,
        ...(patch.notices !== undefined ? { notices: patch.notices } : {}),
        ...(patch.transcriptionModel !== undefined
            ? { transcriptionModel: patch.transcriptionModel }
            : {}),
        ...(patch.helperModel !== undefined
            ? { helperModel: patch.helperModel ?? Prisma.DbNull }
            : {}),
        ...(patch.improveModel !== undefined
            ? { improveModel: patch.improveModel ?? Prisma.DbNull }
            : {}),
        ...(patch.writingContext !== undefined ? { writingContext: patch.writingContext } : {}),
        ...(patch.writingSkills !== undefined ? { writingSkills: patch.writingSkills } : {}),
        ...(patch.sessionEngine !== undefined ? { sessionEngine: patch.sessionEngine } : {}),
        ...(patch.codeTheme !== undefined ? { codeTheme: patch.codeTheme } : {}),
        ...(patch.codeSteps !== undefined ? { codeSteps: patch.codeSteps } : {}),
        ...(patch.workflowSize !== undefined ? { workflowSize: patch.workflowSize } : {}),
        ...(patch.maxConcurrentAgents !== undefined ? { maxConcurrentAgents: patch.maxConcurrentAgents } : {})
    };
    const row = await prisma.polarPreference.upsert({
        where: { userId },
        create: { userId, ...data },
        update: data,
        select: SELECTED
    });
    return preferencesOf(row);
}
