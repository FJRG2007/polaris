/**
 * What the invoice screens send: the customer's fiscal data, checked the same
 * on the till, on the guest's phone and on the server. A refinement's message
 * is a catalog key (`invoice.errors.*`), translated where it is shown.
 */

import { z } from "zod";
import { normalizeTaxId, taxIdKind } from "./invoices";
import { receiptTokenInput } from "./kitchen-schemas";
import { reportInput } from "./report-ranges";

const id = z.string().uuid();

/** ISO 3166 alpha-2, "ES" when not said. */
export const countryCode = z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/);

export const customerInput = z
    .object({
        name: z.string().trim().min(1, "invoice.errors.name").max(120),
        taxId: z.string().trim().min(1, "invoice.errors.taxId").max(32).transform(normalizeTaxId),
        address: z.string().trim().min(1, "invoice.errors.address").max(200),
        postcode: z.string().trim().min(1, "invoice.errors.postcode").max(16),
        city: z.string().trim().min(1, "invoice.errors.city").max(80),
        country: countryCode.default("ES"),
        email: z.union([z.literal(""), z.string().trim().email("invoice.errors.email").max(200)]).default("")
    })
    .superRefine((c, ctx) => {
        if (taxIdKind(c.taxId, c.country) === null) ctx.addIssue({ code: "custom", path: ["taxId"], message: "invoice.errors.taxId" });
        if (c.country === "ES" && !/^\d{5}$/.test(c.postcode)) ctx.addIssue({ code: "custom", path: ["postcode"], message: "invoice.errors.postcode" });
    });
export type CustomerInput = z.infer<typeof customerInput>;

/** Issued at the till for a paid check. */
export const issueInvoiceInput = z.object({ orderId: id, customer: customerInput });

/** Asked for by the customer from the receipt's QR: the receipt's token is the only key. */
export const requestInvoiceInput = z.object({ token: receiptTokenInput, customer: customerInput });

export const invoiceOnly = z.object({ invoiceId: id });

/** The token of an invoice's printable page. */
export const invoiceTokenInput = z.string().regex(/^[A-Za-z0-9_-]{32}$/);

/** The book of invoices issued over a report's period. */
export const invoiceBookInput = reportInput;

/** The first problem of a customer form, as a catalog key, or null when it can be sent. */
export function customerProblem(raw: unknown): string | null {
    const parsed = customerInput.safeParse(raw);
    if (parsed.success) return null;
    const issue = parsed.error.issues[0];
    return issue?.message.startsWith("invoice.errors.") ? issue.message : "invoice.errors.check";
}

/** Each field's problem, as a catalog key, for a form that marks them one by one. */
export function customerProblems(raw: unknown): Partial<Record<keyof CustomerInput, string>> {
    const parsed = customerInput.safeParse(raw);
    if (parsed.success) return {};
    const out: Partial<Record<keyof CustomerInput, string>> = {};
    for (const issue of parsed.error.issues) {
        const field = issue.path[0] as keyof CustomerInput | undefined;
        if (field && !out[field]) out[field] = issue.message.startsWith("invoice.errors.") ? issue.message : "invoice.errors.check";
    }
    return out;
}
