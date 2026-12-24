"use server";

/**
 * Routing forms: the owner's list and editor, and a visitor's answers, which
 * send them to one of the owner's booking pages. The visitor's action asks for
 * no session and is rate limited.
 */

import * as schemas from "../lib/schemas";
import * as routing from "../lib/routing-forms";
import { requireCalendarUser } from "../lib/access";
import { outcome, type Outcome } from "../lib/outcome";
import { refusedInput } from "../lib/scheduling-guard";
import { routingAnswerSchema, routingFormInputSchema } from "../lib/routing-model";
import type { RoutingFormView } from "../lib/scheduling-wire";

export async function listRoutingFormsAction(): Promise<Outcome<{ forms: RoutingFormView[] }>> {
    return outcome(async () => ({
        forms: await routing.listRoutingForms(await requireCalendarUser())
    }));
}

export async function routingFormAction(id: unknown): Promise<Outcome<{ form: RoutingFormView }>> {
    const parsed = schemas.uuidSchema.safeParse(id);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(async () => ({
        form: await routing.routingForm(await requireCalendarUser(), parsed.data)
    }));
}

export async function saveRoutingFormAction(
    id: unknown,
    input: unknown
): Promise<Outcome<{ form: RoutingFormView }>> {
    const parsed = routingFormInputSchema.safeParse(input);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    if (id === null) {
        return outcome(async () => ({
            form: await routing.createRoutingForm(await requireCalendarUser(), parsed.data)
        }));
    }
    const parsedId = schemas.uuidSchema.safeParse(id);
    if (!parsedId.success) return refusedInput(parsedId.error.issues);
    return outcome(async () => ({
        form: await routing.updateRoutingForm(
            await requireCalendarUser(),
            parsedId.data,
            parsed.data
        )
    }));
}

export async function deleteRoutingFormAction(id: unknown): Promise<Outcome<object>> {
    const parsed = schemas.uuidSchema.safeParse(id);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(async () => {
        await routing.deleteRoutingForm(await requireCalendarUser(), parsed.data);
        return {};
    });
}

/** A visitor's answers: where they go next. */
export async function routeVisitorAction(
    input: unknown
): Promise<Outcome<{ kind: "page"; href: string } | { kind: "message"; text: string }>> {
    const parsed = routingAnswerSchema.safeParse(input);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(() => routing.routeVisitor(parsed.data));
}
