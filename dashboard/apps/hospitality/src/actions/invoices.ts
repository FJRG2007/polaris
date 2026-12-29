"use server";

/**
 * Full invoices from the till. Whoever takes payments (`hospitality.use`, a
 * device whose role covers paid checks) issues, prints and opens the invoice
 * of a paid check of their venue; the book of invoices issued is the owner's
 * (`hospitality.manage`), next to the sales report. Every input is validated
 * first.
 */

import * as invoices from "../lib/invoices";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { scoped } from "../lib/reach";
import { openVenueShelf, venueShelfWhere } from "../lib/shelf";
import { orderOnly } from "../model/till-schemas";
import type { PrintOutcome } from "../lib/printing";
import type { InvoiceView } from "../model/invoices";
import { invoiceBookInput, invoiceOnly, issueInvoiceInput } from "../model/invoice-schemas";

/** The full invoice of a check and any rectifying ones, to show before issuing again. */
export async function readCheckInvoicesAction(raw: unknown): Promise<Outcome<{ invoices: InvoiceView[] }>> {
    const input = orderOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.payments.write", async (user) => ({ invoices: await invoices.invoicesOfOrder(input.data.orderId, user) }), "checks");
}

/** Issues the check's full invoice (or answers the one it has) and prints it on the till. */
export async function issueInvoiceAction(raw: unknown): Promise<Outcome<{ invoice: InvoiceView; created: boolean; printed: PrintOutcome | null }>> {
    const input = issueInvoiceInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.payments.write", async (user) => {
        const { invoice, created } = await invoices.issueInvoice(input.data.orderId, input.data.customer, { kind: "staff", actor: user });
        // Printed once per invoice (keyed by it): a retried issue never prints a second paper.
        const printed = created ? await quietly(() => invoices.printInvoice(invoice.id, user, false)) : null;
        return { invoice, created, printed };
    }, "checks");
}

/** Another copy of an invoice on the till printer. */
export async function printInvoiceAction(raw: unknown): Promise<Outcome<{ printed: PrintOutcome }>> {
    const input = invoiceOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.payments.write", async (user) => ({ printed: await invoices.printInvoice(input.data.invoiceId, user, true) }), "checks");
}

/** The book of invoices issued over a report's period. */
export async function readInvoiceBookAction(raw: unknown): Promise<Outcome<{ book: invoices.InvoiceBook | null }>> {
    const input = invoiceBookInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.reports.read", scoped(input.data, async (user) => ({ book: await invoices.readInvoiceBook(input.data, new Date(), venueShelfWhere(await openVenueShelf(user))) })));
}

async function quietly(print: () => Promise<PrintOutcome>): Promise<PrintOutcome | null> {
    try {
        return await print();
    } catch (caught) {
        console.error("[hospitality] invoice not printed", caught instanceof Error ? caught.message : caught);
        return null;
    }
}
