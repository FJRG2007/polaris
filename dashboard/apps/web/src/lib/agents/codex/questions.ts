/**
 * A question Codex asks while it works (`item/tool/requestUserInput`), as the
 * session's AskUserQuestion card, and the card's answer in Codex's fields.
 * Shapes from Codex's generated schema (`ToolRequestUserInputParams`,
 * `ToolRequestUserInputResponse`).
 */

import { z } from "zod";
import type { PermissionStatus } from "../session-permissions";
import type { AskQuestion } from "../session-asks";

export const QUESTION_METHOD = "item/tool/requestUserInput";

/** As many as the card holds. */
const QUESTIONS_MOST = 4;
const OPTIONS_MOST = 20;

const askedSchema = z.object({
    questions: z
        .array(
            z.object({
                id: z.string().min(1).max(200),
                header: z.string().max(4_000).catch(""),
                question: z.string().min(1).max(20_000),
                isSecret: z.boolean().catch(false),
                options: z
                    .array(z.object({ label: z.string().min(1).max(4_000), description: z.string().max(20_000).catch("") }))
                    .min(1)
                    .max(OPTIONS_MOST)
            })
        )
        .min(1)
        .max(QUESTIONS_MOST)
});

/** The questions, each with the id Codex reads its answer by. */
export interface CodexQuestions {
    readonly ids: readonly string[];
    readonly questions: readonly AskQuestion[];
}

/** What is asked, or null for what the card cannot hold: no options to pick
 *  from, or a secret, which is never typed into a conversation. Pure. */
export function codexQuestions(params: unknown): CodexQuestions | null {
    const parsed = askedSchema.safeParse(params);
    if (!parsed.success || parsed.data.questions.some((question) => question.isSecret)) return null;
    const seen = new Set<string>();
    const questions = parsed.data.questions.map((asked, index): AskQuestion => {
        // The card keys its answers by the question's text.
        const text = asked.question.trim().slice(0, 490);
        const question = seen.has(text) ? `${text} (${index + 1})` : text;
        seen.add(question);
        return {
            question,
            ...(asked.header.trim() ? { header: asked.header.trim().slice(0, 60) } : {}),
            multiSelect: false,
            options: asked.options.map((option) => ({
                label: option.label.slice(0, 200),
                ...(option.description ? { description: option.description.slice(0, 500) } : {})
            }))
        };
    });
    return { ids: parsed.data.questions.map((question) => question.id), questions };
}

/** The card's answer as Codex's. What was typed instead of an answer goes as
 *  the first question's; a question left alone has none. Pure. */
export function codexAnswers(
    asked: CodexQuestions,
    status: PermissionStatus,
    answer: unknown
): { answers: Record<string, { answers: string[] }> } {
    const given = z
        .object({ answers: z.record(z.unknown()).catch({}), feedback: z.string().catch("") })
        .catch({ answers: {}, feedback: "" })
        .parse(answer ?? {});
    const answered = status === "allow" || status === "always";
    return {
        answers: Object.fromEntries(
            asked.ids.map((id, index) => {
                const picked = answered ? given.answers[asked.questions[index]!.question] : index === 0 ? given.feedback : "";
                const text = typeof picked === "string" ? picked.trim() : "";
                return [id, { answers: text ? [text] : [] }];
            })
        )
    };
}
