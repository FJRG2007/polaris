"use server";

/**
 * Kitchen paper that has not come out (lib/print-outbox): the list the screens
 * of service and of the kitchen show, a retry and a dismissal. Every input is
 * validated first, and a linked device only ever reaches its own venue.
 */

import { scoped } from "../lib/reach";
import { ownVenue } from "../lib/audit";
import * as outbox from "../lib/print-outbox";
import type { KitchenPrint } from "../lib/printing";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { printJobInput, printJobsInput } from "../model/print-schemas";

export async function readPrintJobsAction(raw: unknown): Promise<Outcome<{ jobs: outbox.PrintJobView[] }>> {
    const input = printJobsInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.orders.read",
        async (user) => (ownVenue(user, input.data.venueId), { jobs: await outbox.readPrintJobs(input.data.venueId) }),
        "service"
    );
}

export async function retryPrintJobAction(raw: unknown): Promise<Outcome<{ printed: KitchenPrint }>> {
    const input = printJobInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.orders.write",
        scoped(input.data, async (user) => (ownVenue(user, input.data.venueId), { printed: await outbox.retryPrintJob(input.data.venueId, input.data.id) })),
        "service"
    );
}

export async function dismissPrintJobAction(raw: unknown): Promise<Outcome<object>> {
    const input = printJobInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.orders.write",
        scoped(input.data, async (user) => {
            ownVenue(user, input.data.venueId);
            await outbox.dismissPrintJob(input.data.venueId, input.data.id);
            return {};
        }),
        "service"
    );
}
