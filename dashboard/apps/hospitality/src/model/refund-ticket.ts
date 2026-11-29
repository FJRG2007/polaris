/**
 * The refund ticket: the slip printed when money goes back on a paid check.
 *
 * It says which check it corrects, what went back and how, who gave it and
 * who approved it, and why. Amounts are negative, the way the Z counts them,
 * so the slip and the report agree. A refund taken with no network whose
 * manager PIN could not be checked says so on paper. A cash refund kicks the
 * drawer, since the money comes out of it.
 *
 * Pure: the caller passes the rows and the words, already translated.
 */

import type { TicketDocumentInput } from "./print-contract";

export interface RefundTicketWords {
    readonly title: string;
    readonly ofTicket: string;
    readonly date: string;
    readonly by: string;
    readonly approvedBy: string;
    readonly unconfirmed: string;
    readonly reason: string;
    /** The single line printed when the refund was an amount, not items. */
    readonly amountLine: string;
    readonly method: string;
}

export interface RefundTicketInput {
    readonly venue: { readonly name: string; readonly businessName: string; readonly taxId: string; readonly address: string; readonly currency: string; readonly footer: string };
    readonly order: { readonly ticketNo: string | null };
    readonly refund: {
        readonly method: string;
        readonly amount: number;
        readonly reason: string;
        readonly byName: string;
        readonly approvedByName: string;
        readonly confirmation: string;
        readonly createdAt: Date;
    };
    /** The lines given back with their totals, empty when it was an amount. */
    readonly lines: ReadonlyArray<{ readonly name: string; readonly quantity: number; readonly unitPrice: number; readonly total: number }>;
    readonly locale: string;
    readonly words: RefundTicketWords;
}

function paymentMethod(method: string): "cash" | "card" | "other" {
    return method === "cash" || method === "card" ? method : "other";
}

export function refundTicket(input: RefundTicketInput): TicketDocumentInput {
    const { venue, order, refund, words } = input;
    const header = [
        { text: venue.businessName || venue.name, bold: true },
        ...(venue.businessName && venue.businessName !== venue.name ? [{ text: venue.name }] : []),
        ...(venue.taxId ? [{ text: venue.taxId }] : []),
        ...venue.address.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 4).map((text) => ({ text })),
        { text: words.title, bold: true, large: true }
    ];
    const when = new Intl.DateTimeFormat(input.locale, { dateStyle: "short", timeStyle: "short" }).format(refund.createdAt);
    const meta = [
        ...(order.ticketNo ? [{ label: words.ofTicket, value: order.ticketNo }] : []),
        { label: words.date, value: when },
        { label: words.by, value: refund.byName || "-" },
        refund.confirmation === "unconfirmed"
            ? { label: words.approvedBy, value: words.unconfirmed }
            : { label: words.approvedBy, value: refund.approvedByName || "-" },
        { label: words.reason, value: refund.reason.slice(0, 200) }
    ];
    const lines = input.lines.length > 0
        ? input.lines.map((l) => ({ quantity: l.quantity, name: l.name, unitPrice: -Math.abs(l.unitPrice), total: -Math.abs(l.total) }))
        : [{ quantity: 1, name: words.amountLine, unitPrice: -refund.amount, total: -refund.amount }];
    const amount = -Math.abs(refund.amount);
    return {
        version: 1,
        kind: "refund",
        currency: venue.currency,
        locale: input.locale,
        header,
        meta,
        lines,
        totals: { subtotal: amount, total: amount },
        payments: [{ method: paymentMethod(refund.method), label: words.method, amount }],
        footer: venue.footer ? venue.footer.split("\n").filter(Boolean).slice(0, 6).map((text) => ({ text })) : [],
        openDrawer: refund.method === "cash"
    };
}
