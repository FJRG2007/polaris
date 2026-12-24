/**
 * Routing forms: a few questions whose answers send a visitor to one of the
 * owner's booking pages (Calendly's routing forms). Rules are tried in order and
 * the first whose answer matches wins; an answer none matches goes to the
 * fallback page, or sees the fallback message.
 *
 * Pure: shared by screens and server.
 */

import { z } from "zod";
import { cleanText, nameSchema, uuidSchema } from "./schemas";
import { MULTI_SEPARATOR, questionSchema, slugSchema, type BookingQuestion } from "./scheduling-schemas";

/** One rule: an answer to a question that sends the visitor to a page. */
export const routeSchema = z.object({
    questionId: z.string().regex(/^[a-z0-9]{4,16}$/),
    value: z
        .string()
        .transform(cleanText)
        .pipe(z.string().min(1, "routing.validation.routeValue").max(200)),
    pageId: uuidSchema
});

export type RoutingRoute = z.infer<typeof routeSchema>;

export const routingFormInputSchema = z
    .object({
        title: nameSchema,
        slug: slugSchema.optional(),
        description: z
            .string()
            .max(2000)
            .transform((value) => value.trim()),
        questions: z.array(questionSchema).min(1, "routing.validation.questionsNeeded").max(10),
        routes: z.array(routeSchema).max(30),
        fallbackPageId: uuidSchema.nullable(),
        fallbackMessage: z
            .string()
            .max(1000)
            .transform((value) => value.trim()),
        askContact: z.boolean(),
        enabled: z.boolean()
    })
    .superRefine((form, context) => {
        const ids = form.questions.map((question) => question.id);
        if (new Set(ids).size !== ids.length)
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["questions"],
                message: "bookingPage.validation.questionTwice"
            });
        form.routes.forEach((route, index) => {
            if (!ids.includes(route.questionId))
                context.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["routes", index],
                    message: "routing.validation.routeQuestion"
                });
        });
        if (form.fallbackPageId === null && form.fallbackMessage === "")
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["fallbackMessage"],
                message: "routing.validation.fallbackNeeded"
            });
    });

export type RoutingFormInput = z.infer<typeof routingFormInputSchema>;

/** What a visitor sends from a routing form; the answers are checked against
 *  the form's own questions separately. */
export const routingAnswerSchema = z.object({
    slug: slugSchema,
    answers: z.record(z.string(), z.string().max(4000)),
    name: z.string().max(200).default(""),
    email: z.string().max(320).default("")
});

function same(left: string, right: string): boolean {
    return left.trim().localeCompare(right.trim(), undefined, { sensitivity: "base" }) === 0;
}

/** Whether an answer matches a rule's value: equal for one answer, among the
 *  picks for several, ignoring case and accents. */
export function answerMatches(question: BookingQuestion, answer: string, value: string): boolean {
    if (!answer) return false;
    if (question.kind === "multi")
        return answer.split(MULTI_SEPARATOR).some((picked) => same(picked, value));
    return same(answer, value);
}

/** Where a set of answers goes: the first matching rule's page, else the
 *  fallback (a page id, or null for the fallback message). */
export function routeFor(
    form: {
        questions: readonly BookingQuestion[];
        routes: readonly RoutingRoute[];
        fallbackPageId: string | null;
    },
    answers: Readonly<Record<string, string>>
): { pageId: string | null; matched: boolean } {
    for (const route of form.routes) {
        const question = form.questions.find((entry) => entry.id === route.questionId);
        if (question && answerMatches(question, answers[question.id] ?? "", route.value))
            return { pageId: route.pageId, matched: true };
    }
    return { pageId: form.fallbackPageId, matched: false };
}

/**
 * The answers a routing form hands the page it sends to: each answer goes to
 * the page's question with the same label, so a page that asks again finds it
 * filled in. Keyed by the page's question ids.
 */
export function carriedAnswers(
    formQuestions: readonly BookingQuestion[],
    pageQuestions: readonly BookingQuestion[],
    answers: Readonly<Record<string, string>>
): Record<string, string> {
    const carried: Record<string, string> = {};
    for (const target of pageQuestions) {
        const source = formQuestions.find((question) => same(question.label, target.label));
        const value = source ? answers[source.id] : undefined;
        if (value) carried[target.id] = value;
    }
    return carried;
}
