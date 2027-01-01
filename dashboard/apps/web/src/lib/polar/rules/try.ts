/**
 * "Try it": what the rules would do with a pasted text, decided here and sent
 * nowhere. Rules that are off or only watching are shown as they would act.
 */

import { z } from "zod";
import { PHASES, type Action, type Mode, type Rule } from "@/lib/polar/rules/schema";
import { applicable, decide, Redactor, type Subject } from "@/lib/polar/rules/engine";

export const trySchema = z.object({
    text: z.string().max(50_000),
    phase: z.enum(PHASES),
    toolName: z.string().max(200).default(""),
    provider: z.string().max(80).default(""),
    model: z.string().max(200).default("")
});
export type TryInput = z.input<typeof trySchema>;

export interface TryResult {
    matched: Array<{
        id: string;
        name: string;
        action: Action;
        mode: Mode;
        kind: string;
        sample: string;
    }>;
    outcome: "block" | "ask" | "route" | "redact" | "none";
    /** The text as it would be sent, when something is redacted. */
    redacted: string | null;
}

export function tryRules(
    rules: readonly Rule[],
    subject: Subject,
    input: TryInput,
    now = new Date()
): TryResult {
    const { text, phase, toolName, provider, model } = trySchema.parse(input);
    let args: unknown = text;
    try {
        if (phase === "tool_call") args = JSON.parse(text);
    } catch {
        args = text;
    }
    // Each rule judged as if it were on, over everyone: the question is what it says.
    const asOn = rules.map((rule) => ({
        ...rule,
        mode: "on" as const,
        definition: { ...rule.definition, who: { teams: [], users: [], apiKeys: [], agents: [] } }
    }));
    const list = applicable(asOn, subject, provider, model);
    const decision = decide(list, {
        phase,
        provider,
        model,
        text,
        args,
        toolName: toolName || undefined,
        cost: null,
        now
    });
    const redacted = decision.redactions.length
        ? new Redactor().apply(text, decision.redactions)
        : null;
    return {
        matched: decision.matched.map((entry) => ({
            id: entry.rule.id,
            name: entry.rule.name,
            action: entry.rule.definition.action,
            mode: rules.find((rule) => rule.id === entry.rule.id)?.mode ?? "on",
            kind: entry.kind,
            sample: entry.sample
        })),
        outcome: decision.block
            ? "block"
            : decision.ask
              ? "ask"
              : decision.route
                ? "route"
                : redacted
                  ? "redact"
                  : "none",
        redacted
    };
}
