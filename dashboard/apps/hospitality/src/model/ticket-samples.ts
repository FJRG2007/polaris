/**
 * The sample papers the template editor previews: a small paid check, its
 * station order, a VOID paper and a Z report, drawn by the same functions as
 * the real ones, with the venue's own header and the template applied - then
 * laid out by the printer layer (`ticketToPrint`), so the preview is the
 * paper. The sample amounts are made up and add up (they go through the one
 * pricing function), and say nothing about the venue's sales. The check
 * carries a line discount and an order discount, so the editor shows how
 * both print.
 *
 * Pure.
 */

import { shiftReport } from "./cash";
import { lineTotal, orderTotals } from "./pricing";
import type { TicketDocumentInput, TicketRaster } from "./print-contract";
import { voidTicket, type VoidTicketWords } from "./void-ticket";
import { applyTemplate, type TemplateKind, type TicketTemplate } from "./ticket-templates";
import { ticketDocumentSchema, ticketToPrint, type PrintDocument, type TicketLabels } from "@polaris/core/receipt-print";
import { kitchenTicket, receiptTicket, shiftTicket, type PrintLine, type PrintOrder, type TicketWords, type VenueHeader } from "./order-tickets";

export interface SampleWords {
    readonly ticket: TicketWords;
    readonly voids: VoidTicketWords;
    readonly say: (key: string, values?: Record<string, string | number>) => string;
    /** Sample item names in the reader's language. */
    readonly items: { readonly drink: string; readonly dish: string; readonly side: string };
    /** Sample discount reasons: one on a line, one on the whole check. */
    readonly discounts: { readonly line: string; readonly order: string };
    readonly table: string;
    readonly waiter: string;
    readonly station: string;
}

const line = (id: string, name: string, unitPrice: number, quantity: number, station: string, course: number, taxRateBp = 1000): PrintLine => ({
    id,
    name,
    quantity,
    unitPrice,
    taxRateBp,
    modifiers: [],
    discount: null,
    note: "",
    course,
    station,
    status: "sent"
});

function sampleOrder(words: SampleWords): PrintOrder {
    const lines: PrintLine[] = [
        line("l1", words.items.drink, 250, 2, "bar", 0),
        { ...line("l2", words.items.dish, 1450, 1, "kitchen", 1), discount: { kind: "percent", value: 1000, reason: words.discounts.line } },
        line("l3", words.items.side, 450, 1, "kitchen", 1)
    ];
    const discount = { kind: "amount", value: 100, reason: words.discounts.order } as const;
    const total = orderTotals(lines, discount, true, 0).total;
    return {
        ticketNo: "T-000123",
        place: words.table,
        covers: 2,
        waiterName: words.waiter,
        note: "",
        discount,
        taxIncluded: true,
        serviceBp: 0,
        lines,
        payments: [{ method: "cash", amount: total, rounding: 0, tip: 0, tendered: 3000 }]
    };
}

/** The sample paper of a kind, before its template. */
export function samplePaper(kind: TemplateKind, venue: VenueHeader, words: SampleWords, locale: string, at: Date): TicketDocumentInput {
    const order = sampleOrder(words);
    if (kind === "receipt") return receiptTicket({ venue, order, locale, at, words: words.ticket, kickDrawer: false });
    if (kind === "kitchen") return kitchenTicket({ stationName: words.station, order, lines: order.lines.filter((l) => l.station === "kitchen"), locale, at, words: words.ticket });
    if (kind === "void") return voidTicket({ stationName: words.station, order, lines: [order.lines[2]!], reason: words.voids.reason, by: words.waiter, locale, at, words: { ...words.ticket, ...words.voids } });
    const totals = orderTotals(order.lines, order.discount, order.taxIncluded, order.serviceBp ?? 0);
    const report = shiftReport({
        float: 10_000,
        orders: [{ total: totals.total, discounts: totals.discounts, covers: 2, status: "paid", lines: order.lines.map((l) => ({ name: l.name, quantity: l.quantity, total: lineTotal(l), taxRateBp: l.taxRateBp })) }],
        payments: [{ method: "cash", amount: totals.total, tip: 0, tendered: 3000, staff: words.waiter }],
        moves: []
    });
    return shiftTicket({
        venue,
        locale,
        report: { ...report, voids: [{ kind: "lineVoid", count: 1, amount: 450, unknown: 0 }] },
        shift: { zNumber: 42, openedAt: at, closedAt: at, openedByName: words.waiter, closedByName: words.waiter, counted: report.expected, expected: report.expected },
        carried: { count: 0, due: 0 },
        copy: false,
        say: words.say
    });
}

/**
 * The sample laid out as the printer will print it, with the template applied
 * (one copy shown). `logo` is the venue's raster for the paper being shown; it
 * heads the receipt when the template keeps the logo on, as it does on paper.
 */
export function samplePrint(
    kind: TemplateKind,
    template: TicketTemplate,
    venue: VenueHeader,
    words: SampleWords,
    labels: TicketLabels,
    locale: string,
    at: Date,
    waiterLabel?: string,
    logo?: TicketRaster | null
): PrintDocument {
    const applied = applyTemplate(samplePaper(kind, venue, words, locale, at), template, waiterLabel);
    const withQr = kind === "receipt" && template.qr ? { ...applied, qr: "https://example.invalid/receipt" } : applied;
    const image = kind === "receipt" && template.logo && logo ? { type: "image" as const, ...logo, align: "center" as const } : null;
    return ticketToPrint(ticketDocumentSchema.parse({ ...withQr, copies: 1 }), labels, image);
}
