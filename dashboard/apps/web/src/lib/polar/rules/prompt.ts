/**
 * The rules over what is about to be sent: every piece of text in the call,
 * with its history. Pure apart from what it is handed.
 *
 * What is new since the model last answered can be blocked, asked about or
 * routed. Older turns are never a reason to refuse the call, so one refused
 * message does not end a conversation: what a rule would refuse there is
 * redacted instead, and never sent.
 */

import type { StepBudget } from "@/lib/polar/rules/regex";
import type { Phase, Rule } from "@/lib/polar/rules/schema";
import type { LanguageModelV4Prompt } from "@ai-sdk/provider";
import { decide, Redactor, type Decision, type Facts } from "@/lib/polar/rules/engine";

export interface CallFacts {
    provider: string;
    model: string;
    cost: number | null;
    size: number;
    now: Date;
    /** What checking the whole request may spend, its answer included. */
    budget: StepBudget;
}

export interface PromptOutcome {
    prompt: LanguageModelV4Prompt;
    block: Rule | null;
    ask: { rule: Rule; text: string } | null;
    route: Rule | null;
    decisions: Array<{ phase: Phase; decision: Decision }>;
}

interface Segment {
    text: string;
    phases: Phase[];
    fresh: boolean;
    toolName?: string;
    args?: unknown;
}

/** Walks the call's text, replacing each piece with what `visit` returns. */
export function mapPrompt(prompt: LanguageModelV4Prompt, visit: (segment: Segment) => string): LanguageModelV4Prompt {
    let answered = -1;
    prompt.forEach((message, index) => {
        if (message.role === "assistant") answered = index;
    });
    return prompt.map((message, index) => {
        const fresh = index > answered && message.role !== "system";
        if (message.role === "system") {
            return { ...message, content: visit({ text: message.content, phases: ["prompt"], fresh: false }) };
        }
        const content = (message.content as unknown as Array<Record<string, unknown>>).map((part) => {
            if (part.type === "text" || part.type === "reasoning") {
                const phases: Phase[] = message.role === "assistant" ? ["prompt", "answer"] : ["prompt"];
                const text = visit({ text: part.text as string, phases, fresh });
                return text === part.text ? part : { ...part, text };
            }
            if (part.type === "tool-call") {
                const input = mapStrings(part.input, (text) =>
                    visit({ text, phases: ["prompt", "tool_call"], fresh, toolName: part.toolName as string, args: part.input })
                );
                return { ...part, input };
            }
            if (part.type === "tool-result") {
                const output = part.output as { type: string; value?: unknown };
                const phases: Phase[] = ["tool_result"];
                const toolName = part.toolName as string;
                const value = mapStrings(output.value, (text) => visit({ text, phases, fresh, toolName }));
                return output.value === undefined ? part : { ...part, output: { ...output, value } };
            }
            if (part.type === "file") return mapFile(part, fresh, visit);
            return part;
        });
        return { ...message, content };
    }) as LanguageModelV4Prompt;
}

/** Every string inside a value, as JSON holds it. Keys and file bytes stay. */
export function mapStrings(value: unknown, map: (text: string) => string, depth = 0): unknown {
    if (typeof value === "string") return map(value);
    if (!value || typeof value !== "object" || depth > 12) return value;
    if (Array.isArray(value)) return value.map((item) => mapStrings(item, map, depth + 1));
    return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, key === "data" ? item : mapStrings(item, map, depth + 1)])
    );
}

const TEXTUAL = /^text\/|[/+](json|xml|yaml|csv|x-sh|javascript|typescript|sql)\b/i;

/** A file is read as its name, type and, when it is text, its content. */
function mapFile(part: Record<string, unknown>, fresh: boolean, visit: (segment: Segment) => string) {
    const data = part.data as { type: string; data?: Uint8Array | string; text?: string; url?: URL };
    const header = `${String(part.filename ?? "")}\n${String(part.mediaType ?? "")}`;
    visit({ text: header, phases: ["file"], fresh });
    if (data.type === "text") {
        const text = visit({ text: data.text ?? "", phases: ["file", "prompt"], fresh });
        return text === data.text ? part : { ...part, data: { ...data, text } };
    }
    if (data.type !== "data" || !TEXTUAL.test(String(part.mediaType ?? ""))) return part;
    const source = typeof data.data === "string" ? Buffer.from(data.data, "base64") : Buffer.from(data.data ?? []);
    const before = source.toString("utf8");
    const after = visit({ text: before, phases: ["file", "prompt"], fresh });
    if (after === before) return part;
    const bytes = Buffer.from(after, "utf8");
    return { ...part, data: { ...data, data: typeof data.data === "string" ? bytes.toString("base64") : bytes } };
}

/** History cannot be refused, only withheld. */
function withheld(rules: readonly Rule[]): Rule[] {
    return rules.map((rule) =>
        rule.definition.action === "block" || rule.definition.action === "ask"
            ? { ...rule, definition: { ...rule.definition, action: "redact" as const, restore: true } }
            : rule
    );
}

export function promptSize(prompt: LanguageModelV4Prompt): number {
    let size = 0;
    mapPrompt(prompt, (segment) => {
        size += segment.text.length;
        return segment.text;
    });
    return size;
}

export async function checkPrompt(
    rules: readonly Rule[],
    prompt: LanguageModelV4Prompt,
    call: CallFacts,
    redactor: Redactor,
    /** Whether the person already approved this rule for this text. */
    approved: (rule: Rule, text: string) => boolean = () => false
): Promise<PromptOutcome> {
    const outcome: Omit<PromptOutcome, "prompt"> = { block: null, ask: null, route: null, decisions: [] };
    const older = withheld(rules);
    let judged = false;
    const run = (segment: Segment): string => {
        const list = segment.fresh ? rules : older;
        let text = segment.text;
        const hits: Decision["redactions"] = [];
        for (const phase of segment.phases) {
            const facts: Facts = {
                ...call,
                phase,
                text,
                toolName: segment.toolName,
                args: segment.args
            };
            const decision = decide(list, facts);
            hits.push(...decision.redactions);
            outcome.route ??= decision.route;
            if (!segment.fresh) continue;
            judged = true;
            outcome.block ??= decision.block;
            if (decision.ask && !approved(decision.ask, text)) outcome.ask ??= { rule: decision.ask, text };
            if (decision.matched.length) outcome.decisions.push({ phase, decision });
        }
        return redactor.apply(text, hits);
    };
    const segments: Segment[] = [];
    mapPrompt(prompt, (segment) => {
        segments.push(segment);
        return segment.text;
    });
    const checked: string[] = [];
    for (const segment of segments) {
        await call.budget.breathe();
        checked.push(run(segment));
    }
    let at = 0;
    const mapped = mapPrompt(prompt, () => checked[at++]!);
    // Rules about the call itself (size, cost, hour) are judged even when
    // nothing new carries text.
    if (!judged) run({ text: "", phases: ["prompt"], fresh: true });
    return { ...outcome, prompt: mapped };
}
