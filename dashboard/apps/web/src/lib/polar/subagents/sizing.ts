/**
 * How many subagents a task may use: the person's size guideline and the
 * ceiling they type in a prompt.
 *
 * The guideline follows Claude Code's `workflowSizeGuideline`
 * (https://code.claude.com/docs/en/workflows#set-a-size-guideline):
 * `unrestricted`, `small` (fewer than 5), `medium` (fewer than 10, the
 * default) and `large` (fewer than 50). It is advice the model is told, not a
 * cap, and a prompt that calls for a different scale overrides it; a size the
 * person chose also replaces the 25-agent "Large workflow" threshold.
 *
 * Polaris goes one step further than Claude Code on purpose: a ceiling typed in
 * the prompt ("use at most 5 agents", "usa como mucho 5 agentes") is enforced
 * in code, not only told to the model, because Polar also runs on models that
 * do not keep to a number they were asked for.
 *
 * Client-safe and pure.
 */

import { z } from "zod";

export const WORKFLOW_SIZES = ["unrestricted", "small", "medium", "large"] as const;
export type WorkflowSize = (typeof WORKFLOW_SIZES)[number];
export const workflowSizeSchema = z.enum(WORKFLOW_SIZES);

/** The agent count each size aims under. */
export const SIZE_AIM: Readonly<Record<Exclude<WorkflowSize, "unrestricted">, number>> = {
    small: 5,
    medium: 10,
    large: 50
};

/** The size in force when the person has not chosen one. */
export const DEFAULT_WORKFLOW_SIZE: WorkflowSize = "medium";

/** Claude Code's `Large workflow` threshold under the default guideline. */
export const LARGE_WORKFLOW_AGENTS = 25;

/** Most agents one task may use at all (Claude Code's per-run cap). */
export const RUN_AGENTS_MAX = 1000;

/** Subagents one person may have running at once, unless they chose otherwise. */
export const AGENTS_AT_ONCE_DEFAULT = 4;
export const AGENTS_AT_ONCE_MIN = 1;
export const AGENTS_AT_ONCE_MAX = 20;
export const agentsAtOnceSchema = z.number().int().min(AGENTS_AT_ONCE_MIN).max(AGENTS_AT_ONCE_MAX);

/** A stored size that still reads as one, or null (the default). */
export function workflowSizeOf(raw: unknown): WorkflowSize | null {
    const parsed = workflowSizeSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
}

/** A stored "agents at once" that still reads as one, or null (the default). */
export function agentsAtOnceOf(raw: unknown): number | null {
    const parsed = agentsAtOnceSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
}

/** A ceiling typed in a prompt, and where it is in the text. */
export interface PromptBudget {
    readonly max: number;
    readonly start: number;
    readonly end: number;
}

const EN_NUMBERS = [
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
    "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen",
    "nineteen", "twenty"
];
const ES_NUMBERS: Readonly<Record<string, number>> = {
    cero: 0, un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7,
    ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15,
    "dieciséis": 16, dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19, veinte: 20
};

const NUMBER = `(\\d{1,6}|${[...EN_NUMBERS, ...Object.keys(ES_NUMBERS)].sort((a, b) => b.length - a.length).join("|")})`;
const EN_AGENTS = "(?:sub-?)?agents?";
const ES_AGENTS = "(?:sub)?agentes?";
// Letters on either side end a word in any script; `\b` only knows ASCII.
const OPEN = "(?<![\\p{L}\\p{N}_])";
const CLOSE = "(?![\\p{L}\\p{N}_])";

/** Each phrase, with the group that holds the number (none: zero agents). */
const PHRASES: readonly RegExp[] = [
    // English
    `(?:use\\s+)?(?:at\\s+most|no\\s+more\\s+than|not\\s+more\\s+than|max(?:imum)?(?:\\s+of)?|up\\s+to|only)\\s+${NUMBER}\\s+${EN_AGENTS}`,
    `use\\s+${NUMBER}\\s+${EN_AGENTS}`,
    `${NUMBER}\\s+${EN_AGENTS}\\s+(?:max(?:imum)?|at\\s+most|tops)`,
    "(?:without|no)\\s+sub-?agents?",
    "without\\s+agents?",
    "(?:do\\s+not|don't|don’t)\\s+use\\s+(?:any\\s+)?sub-?agents?",
    // Spanish
    `(?:usa(?:r)?\\s+|utiliza(?:r)?\\s+)?(?:como\\s+m[aá]ximo|como\\s+mucho|m[aá]ximo(?:\\s+de)?|no\\s+m[aá]s\\s+de|hasta|s[oó]lo|solamente)\\s+${NUMBER}\\s+${ES_AGENTS}`,
    `(?:usa(?:r)?|utiliza(?:r)?)\\s+${NUMBER}\\s+${ES_AGENTS}`,
    `${NUMBER}\\s+${ES_AGENTS}\\s+(?:como\\s+m[aá]ximo|como\\s+mucho|m[aá]ximo)`,
    "sin\\s+(?:sub)?agentes?",
    "no\\s+uses\\s+(?:ning[uú]n\\s+)?(?:sub)?agentes?"
].map((source) => new RegExp(`${OPEN}${source}${CLOSE}`, "giu"));

/** The text with code spans and fences blanked to spaces, so indices still
 *  match: a phrase in backticks is quoted, not asked for. */
export function maskCode(text: string): string {
    return text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, (span) => " ".repeat(span.length));
}

function numberOf(word: string | undefined): number | null {
    if (word === undefined) return 0;
    if (/^\d+$/.test(word)) return Number(word);
    const lower = word.toLowerCase();
    const en = EN_NUMBERS.indexOf(lower);
    if (en >= 0) return en;
    return ES_NUMBERS[lower] ?? null;
}

/**
 * The ceiling a prompt names, or null when it names none. The last phrase
 * wins when there are several (a correction reads after what it corrects);
 * the number is held to 0-1000.
 */
export function readPromptBudget(text: string): PromptBudget | null {
    const masked = maskCode(text.slice(0, 50_000));
    let found: PromptBudget | null = null;
    for (const phrase of PHRASES) {
        phrase.lastIndex = 0;
        for (const match of masked.matchAll(phrase)) {
            const value = numberOf(match[1]);
            if (value === null || match.index === undefined) continue;
            const max = Math.min(RUN_AGENTS_MAX, Math.max(0, value));
            const start = match.index;
            if (!found || start > found.start) found = { max, start, end: start + match[0].length };
        }
    }
    return found;
}

/** What a task may use and where that came from. */
export interface AgentBudget {
    /** The size in force (the person's, else the default). */
    readonly size: WorkflowSize;
    /** Whether the person chose the size, which moves the warning threshold. */
    readonly chosen: boolean;
    /** The count to aim under; null when unrestricted. */
    readonly aim: number | null;
    /** The enforced ceiling; only a prompt sets one. */
    readonly cap: number | null;
    readonly source: "prompt" | "setting" | "default";
}

export const agentBudgetSchema = z.object({
    size: workflowSizeSchema,
    chosen: z.boolean(),
    aim: z.number().int().min(0).max(RUN_AGENTS_MAX).nullable(),
    cap: z.number().int().min(0).max(RUN_AGENTS_MAX).nullable(),
    source: z.enum(["prompt", "setting", "default"])
});

/** The prompt's ceiling when it names one, else the size guideline. */
export function effectiveBudget({
    prompt,
    setting
}: {
    prompt: string;
    setting: WorkflowSize | null;
}): AgentBudget {
    const size = setting ?? DEFAULT_WORKFLOW_SIZE;
    const chosen = setting !== null;
    const typed = readPromptBudget(prompt);
    if (typed) return { size, chosen, aim: typed.max, cap: typed.max, source: "prompt" };
    return {
        size,
        chosen,
        aim: size === "unrestricted" ? null : SIZE_AIM[size],
        cap: null,
        source: chosen ? "setting" : "default"
    };
}

/** The line a turn's system prompt carries for the budget; empty when none. */
export function budgetPromptLine(budget: AgentBudget): string {
    if (budget.cap === 0)
        return "The person asked you not to use subagents for this task: do all of it yourself.";
    if (budget.cap !== null)
        return `Use at most ${budget.cap} subagent${budget.cap === 1 ? "" : "s"} in total for this task (the person asked for it). Plan the split before starting any; a start past that number is refused.`;
    if (budget.aim !== null)
        return `When you split this task among subagents, aim for fewer than ${budget.aim}, unless the person asks for a different number.`;
    return "";
}

/** How many agents make a run "Large workflow": a chosen size's count, else 25. */
export function largeThreshold(budget: Pick<AgentBudget, "size" | "chosen">): number {
    if (!budget.chosen || budget.size === "unrestricted") return LARGE_WORKFLOW_AGENTS;
    return SIZE_AIM[budget.size];
}

/** What the model reads when a start goes past the prompt's ceiling. */
export function sizeCapSentence(cap: number): string {
    return cap === 0
        ? "The person asked for no subagents for this task. Do the rest yourself; do not retry."
        : `The person asked for at most ${cap} subagent${cap === 1 ? "" : "s"} for this task and ${cap} ${cap === 1 ? "has" : "have"} started. Do the rest yourself; do not retry.`;
}

/** Most starts one turn may make under a budget, never past the run cap. */
export function startsPerTurn(budget: AgentBudget | null, floor: number): number {
    if (budget?.cap != null) return Math.min(RUN_AGENTS_MAX, budget.cap);
    const aim = budget?.aim ?? 0;
    return Math.min(RUN_AGENTS_MAX, Math.max(floor, aim * 2));
}

/** A `/config` change, or why it does not read. */
export type ConfigChange =
    | { readonly key: "workflowSize"; readonly value: WorkflowSize | null }
    | { readonly key: "maxConcurrentAgents"; readonly value: number | null };

/**
 * `/config` words, as Claude Code's `/config workflowSizeGuideline=small`:
 * `workflow-size=small` (or `workflowSizeGuideline`), and `agents-at-once=6`
 * (or `max-agents`). `default` puts either back. Null when the words name
 * neither or the value does not read.
 */
export function readConfigChange(args: string): ConfigChange | null {
    const match = /^\s*([a-z-]+)\s*[=:\s]\s*([a-z0-9]+)\s*$/i.exec(args);
    if (!match) return null;
    const key = match[1]!.toLowerCase().replace(/-/g, "");
    const value = match[2]!.toLowerCase();
    if (key === "workflowsize" || key === "workflowsizeguideline" || key === "dynamicworkflowsize") {
        if (value === "default") return { key: "workflowSize", value: null };
        const size = workflowSizeOf(value);
        return size ? { key: "workflowSize", value: size } : null;
    }
    if (key === "agentsatonce" || key === "maxagents" || key === "maxconcurrentagents") {
        if (value === "default") return { key: "maxConcurrentAgents", value: null };
        const count = /^\d+$/.test(value) ? agentsAtOnceOf(Number(value)) : null;
        return count === null ? null : { key: "maxConcurrentAgents", value: count };
    }
    return null;
}

/** The part an answer carries with its prompt's budget, for the counter. */
export const BUDGET_PART = "data-polar-budget";

export const budgetPartSchema = agentBudgetSchema.extend({
    /** When the prompt was sent: the runs since then are this budget's. */
    since: z.number().int().nonnegative()
});
export type BudgetPart = z.infer<typeof budgetPartSchema>;

export function readBudgetPart(raw: unknown): BudgetPart | null {
    const parsed = budgetPartSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
}

/** The counter's numbers: what this prompt started against its budget. */
export interface AgentCounter {
    readonly started: number;
    readonly running: number;
    readonly budget: AgentBudget;
    /** Past the Large workflow threshold. */
    readonly large: boolean;
}

/** The counter for the runs a prompt started, or null when it started none. */
export function agentCounter(
    runs: readonly { startedAt: number | null; status: string }[],
    part: BudgetPart
): AgentCounter | null {
    const mine = runs.filter((run) => run.startedAt !== null && run.startedAt >= part.since);
    if (mine.length === 0) return null;
    return {
        started: mine.length,
        running: mine.filter((run) => run.status === "running").length,
        budget: part,
        large: mine.length > largeThreshold(part)
    };
}
