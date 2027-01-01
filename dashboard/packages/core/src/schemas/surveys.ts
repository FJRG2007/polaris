/**
 * Surveys: a few questions a site asks its visitors in a corner of the page. The
 * definition is written in Polaris and drawn by `public/analytics-survey.js`; the
 * answers come from anonymous traffic, so they are read against the definition
 * and anything it did not ask is dropped.
 */

import { z } from "zod";

const questionId = z.string().regex(/^[a-z0-9]{1,16}$/);
const asked = z.string().trim().min(1).max(240);
const options = z
    .array(z.string().trim().min(1).max(120))
    .min(2)
    .max(12)
    .refine((list) => new Set(list).size === list.length);

const common = { id: questionId, text: asked, required: z.boolean().default(true) };
export const surveyQuestionSchema = z.discriminatedUnion("kind", [
    /** 1 to 5. */
    z.object({ ...common, kind: z.literal("rating") }),
    /** 0 to 10: how likely they are to recommend it. */
    z.object({ ...common, kind: z.literal("recommend") }),
    z.object({ ...common, kind: z.literal("choice"), options }),
    z.object({ ...common, kind: z.literal("choices"), options }),
    z.object({ ...common, kind: z.literal("text") })
]);
export type SurveyQuestion = z.infer<typeof surveyQuestionSchema>;
export type SurveyQuestionKind = SurveyQuestion["kind"];
export const SURVEY_QUESTION_KINDS = ["rating", "recommend", "choice", "choices", "text"] as const;

export const surveyDefinitionSchema = z.object({
    questions: z
        .array(surveyQuestionSchema)
        .min(1)
        .max(10)
        .refine((list) => new Set(list.map((question) => question.id)).size === list.length),
    /** Said once it is sent. Empty is "Thank you" in the page's own language. */
    thanks: z.string().trim().max(240).default(""),
    /** Pages it appears on, `*` as a trailing prefix. Empty is every page. */
    paths: z.array(z.string().trim().min(1).max(200).startsWith("/")).max(20).default([]),
    when: z
        .discriminatedUnion("type", [
            z.object({ type: z.literal("seconds"), value: z.number().int().min(0).max(600) }),
            z.object({ type: z.literal("scroll"), value: z.number().int().min(1).max(100) }),
            z.object({ type: z.literal("event"), value: z.string().trim().min(1).max(120) })
        ])
        .default({ type: "seconds", value: 5 }),
    /** Share of visitors asked, in percent. */
    sample: z.number().int().min(1).max(100).default(100),
    side: z.enum(["end", "start"]).default("end")
});
export type SurveyDefinition = z.infer<typeof surveyDefinitionSchema>;

export const SURVEY_STATES = ["draft", "live", "closed"] as const;
export type SurveyState = (typeof SURVEY_STATES)[number];

export const surveyInputSchema = z.object({
    name: z.string().trim().min(1).max(80),
    state: z.enum(SURVEY_STATES),
    definition: surveyDefinitionSchema
});
export type SurveyInput = z.infer<typeof surveyInputSchema>;

const siteKey = z.string().min(1).max(64);

/** What the page sends: that it was shown, that it was closed, or the answers so far. */
export const surveyBeatSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("shown"), key: siteKey, survey: z.string().uuid() }),
    z.object({ type: z.literal("closed"), key: siteKey, survey: z.string().uuid() }),
    z.object({
        type: z.literal("answer"),
        key: siteKey,
        survey: z.string().uuid(),
        /** Made up by the page, so the answers to later questions join the first. */
        id: z.string().uuid(),
        url: z.string().max(2048),
        done: z.boolean().default(false),
        answers: z.record(
            z.string().max(16),
            z.union([z.number(), z.string().max(4000), z.array(z.string().max(120)).max(12)])
        )
    })
]);
export type SurveyBeat = z.infer<typeof surveyBeatSchema>;
export type SurveyAnswer = number | string | string[];

/** The answers that fit what was asked, everything else left out. */
export function surveyAnswers(
    questions: readonly SurveyQuestion[],
    given: Readonly<Record<string, unknown>>
): Record<string, SurveyAnswer> {
    const kept: Record<string, SurveyAnswer> = {};
    for (const question of questions) {
        const value = Object.prototype.hasOwnProperty.call(given, question.id)
            ? given[question.id]
            : undefined;
        if (question.kind === "rating" || question.kind === "recommend") {
            const [least, most] = question.kind === "rating" ? [1, 5] : [0, 10];
            if (
                typeof value === "number" &&
                Number.isInteger(value) &&
                value >= least! &&
                value <= most!
            )
                kept[question.id] = value;
        } else if (question.kind === "text") {
            const text = typeof value === "string" ? value.trim().slice(0, 2000) : "";
            if (text) kept[question.id] = text;
        } else if (question.kind === "choice") {
            if (typeof value === "string" && question.options.includes(value))
                kept[question.id] = value;
        } else {
            const chosen = Array.isArray(value)
                ? question.options.filter((option) => value.includes(option))
                : [];
            if (chosen.length) kept[question.id] = chosen;
        }
    }
    return kept;
}

/** How likely people are to recommend it, -100 to 100: those who answered 9 or 10
 *  less those who answered 6 or under, as a share of everybody. */
export function recommendScore(counts: ReadonlyMap<number, number>): number | null {
    let total = 0;
    let score = 0;
    for (const [value, count] of counts) {
        total += count;
        if (value >= 9) score += count;
        else if (value <= 6) score -= count;
    }
    return total ? Math.round((score / total) * 100) : null;
}
