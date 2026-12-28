/**
 * Full invoices of paid checks, issued at the till or asked for by the
 * customer from the receipt's QR, and rectifying invoices for money given
 * back after one.
 *
 * - One full invoice per check. Asking again (a second till, a phone pressing
 *   twice, a retry) answers the invoice already issued, whatever data came with
 *   it: the check's row lock serializes the askers and a partial unique index
 *   in the database backs it.
 * - Its number is the next of the venue's own full-invoice series for the
 *   year, taken from a counter row inside the same transaction, so the series
 *   has no gaps and never repeats; a rectifying invoice has a series of its own.
 * - Only a paid check with nothing given back is invoiced. One with a refund or
 *   reopened is refused: its simplified ticket no longer says what was paid, and
 *   a replacing invoice must. Money given back after a full invoice is issued
 *   gets a rectifying invoice in the same transaction as the refund
 *   (`rectifyRefund`, called from lib/refunds).
 * - The invoice keeps the venue's legal data as it was when issued, and the
 *   database refuses any change to it.
 *
 * Nothing here signs an invoice or sends it to a tax agency.
 *
 * Server-only.
 */

import { Prisma, prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { randomBytes, randomUUID } from "node:crypto";
import { audit, nextNumber, ownVenue, type Actor } from "./audit";
import { hospitalityT, type HospitalityTranslator } from "./i18n";
import { HospitalityRefusal } from "./outcome";
import { publishHospitalityChange } from "./live";
import { readDiscount, readModifiers } from "./orders";
import { printOnTill, ticketLocale, type PrintOutcome } from "./printing";
import { reportVenue } from "./reports";
import { venueFilter } from "./shelf";
import { venueZone } from "../model/availability";
import { lineTotal, type TaxShare } from "../model/pricing";
import { resolveRange, type ReportInput } from "../model/report-ranges";
import type { CustomerInput } from "../model/invoice-schemas";
import {
    canRequest,
    invoiceDraft,
    invoiceNumber,
    invoiceTicket,
    lastRequestDay,
    leftByRate,
    rectifyingDraft,
    rectifyingPrefix,
    seriesKey,
    seriesYear,
    type InvoiceAdjustment,
    type InvoiceKind,
    type InvoiceLine,
    type InvoiceSeller,
    type InvoiceView,
    type InvoiceWords
} from "../model/invoices";

const TOKEN = /^[A-Za-z0-9_-]{32}$/;

/** Who issues: someone at the till, or the customer from the receipt. */
export type Issuer = { readonly kind: "staff"; readonly actor: Actor } | { readonly kind: "guest" };

type InvoiceRow = Prisma.HospitalityInvoiceGetPayload<object>;

function asArray<T>(value: unknown): T[] {
    return Array.isArray(value) ? (value as T[]) : [];
}

function sellerOf(value: unknown): InvoiceSeller {
    const s = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    const text = (key: string) => (typeof s[key] === "string" ? (s[key] as string) : "");
    return { name: text("name"), businessName: text("businessName"), taxId: text("taxId"), address: text("address") };
}

function viewOf(row: InvoiceRow, correctsNumber: string | null = null): InvoiceView {
    return {
        id: row.id,
        kind: row.kind === "rectifying" ? "rectifying" : "full",
        number: row.number,
        issuedAt: row.issuedAt.toISOString(),
        replacesTicketNo: row.replacesTicketNo,
        correctsNumber,
        customer: {
            name: row.customerName,
            taxId: row.customerTaxId,
            address: row.customerAddress,
            postcode: row.customerPostcode,
            city: row.customerCity,
            country: row.customerCountry,
            email: row.customerEmail
        },
        seller: sellerOf(row.seller),
        lines: asArray<InvoiceLine>(row.lines),
        adjustments: asArray<InvoiceAdjustment>(row.adjustments),
        taxes: asArray<TaxShare>(row.taxes),
        total: row.total,
        currency: row.currency,
        token: row.token,
        via: row.via
    };
}

async function withCorrects(row: InvoiceRow): Promise<InvoiceView> {
    if (row.kind !== "rectifying" || !row.correctsId) return viewOf(row);
    const full = await prisma.hospitalityInvoice.findUnique({ where: { id: row.correctsId }, select: { number: true } });
    return viewOf(row, full?.number ?? null);
}

/** The venue's legal data an invoice needs: a name, a tax id and an address. */
export function venueReady(venue: { name: string; businessName: string; taxId: string; address: string }): boolean {
    return Boolean((venue.businessName || venue.name).trim() && venue.taxId.trim() && venue.address.trim());
}

function fullOf(orderId: string) {
    return prisma.hospitalityInvoice.findFirst({ where: { orderId, kind: "full" } });
}

function newToken(): string {
    return randomBytes(24).toString("base64url");
}

/**
 * The full invoice of a paid check: the one already issued, or a new one with
 * the next number of the venue's series. `created` says which.
 */
export async function issueInvoice(orderId: string, customer: CustomerInput, issuer: Issuer): Promise<{ invoice: InvoiceView; created: boolean }> {
    const head = await prisma.hospitalityOrder.findUnique({ where: { id: orderId }, select: { venueId: true, status: true } });
    if (!head) throw new HospitalityRefusal("orders.gone");
    if (issuer.kind === "staff") ownVenue(issuer.actor, head.venueId);
    const existing = await fullOf(orderId);
    if (existing) return { invoice: viewOf(existing), created: false };
    if (head.status !== "paid") throw new HospitalityRefusal("invoice.notPaid");
    const venue = await prisma.hospitalityVenue.findUniqueOrThrow({
        where: { id: head.venueId },
        select: { name: true, businessName: true, taxId: true, address: true, currency: true, invoicePrefix: true, timeZone: true, country: true }
    });
    if (!venueReady(venue)) throw new HospitalityRefusal(issuer.kind === "staff" ? "invoice.venueIncomplete" : "invoice.notOffered");
    const year = seriesYear(venue);
    const byName = issuer.kind === "staff" ? issuer.actor.name : "";
    try {
        const made = await prisma.$transaction(async (tx) => {
            // The lock: a second till or phone asking waits here, then finds this invoice.
            const locked = await tx.hospitalityOrder.updateMany({ where: { id: orderId, status: "paid" }, data: { version: { increment: 1 } } });
            if (locked.count === 0) throw new HospitalityRefusal("invoice.notPaid");
            const again = await tx.hospitalityInvoice.findFirst({ where: { orderId, kind: "full" } });
            if (again) return { row: again, created: false };
            const order = await tx.hospitalityOrder.findUniqueOrThrow({
                where: { id: orderId },
                select: { ticketNo: true, discount: true, taxIncluded: true, serviceBp: true, lines: true, _count: { select: { refunds: true } } }
            });
            if (order._count.refunds > 0) throw new HospitalityRefusal("invoice.refunded");
            const draft = invoiceDraft({
                lines: order.lines.map((l) => ({ ...l, modifiers: readModifiers(l.modifiers), discount: readDiscount(l.discount) })),
                discount: readDiscount(order.discount),
                taxIncluded: order.taxIncluded,
                serviceBp: order.serviceBp
            });
            const n = await nextNumber(tx, seriesKey(head.venueId, "full", year));
            const number = invoiceNumber(venue.invoicePrefix || "F", year, n);
            const row = await tx.hospitalityInvoice.create({
                data: {
                    id: randomUUID(),
                    venueId: head.venueId,
                    orderId,
                    kind: "full",
                    number,
                    year,
                    replacesTicketNo: order.ticketNo ?? "",
                    customerName: customer.name,
                    customerTaxId: customer.taxId,
                    customerAddress: customer.address,
                    customerPostcode: customer.postcode,
                    customerCity: customer.city,
                    customerCountry: customer.country,
                    customerEmail: customer.email ?? "",
                    seller: { name: venue.name, businessName: venue.businessName, taxId: venue.taxId, address: venue.address },
                    lines: draft.lines as unknown as Prisma.InputJsonValue,
                    adjustments: draft.adjustments as unknown as Prisma.InputJsonValue,
                    taxes: draft.taxes as unknown as Prisma.InputJsonValue,
                    total: draft.total,
                    currency: venue.currency,
                    token: newToken(),
                    via: issuer.kind,
                    byName
                }
            });
            const entry = { venueId: head.venueId, orderId, subjectId: row.id, kind: "invoice.issue", payload: { number, replaces: order.ticketNo, total: draft.total, via: issuer.kind } };
            if (issuer.kind === "staff") await audit(tx, issuer.actor, entry);
            else await tx.hospitalityAuditEvent.create({ data: { ...entry, actorName: "", actorKind: "guest", payload: entry.payload as Prisma.InputJsonValue } });
            return { row, created: true };
        });
        if (made.created) publishHospitalityChange({ venueId: head.venueId, actorId: issuer.kind === "staff" ? issuer.actor.id : "guest", topic: "cash" });
        return { invoice: viewOf(made.row), created: made.created };
    } catch (caught) {
        // Two askers past the lock at once (never, but the index says so): the one that won is the invoice.
        if (caught instanceof Prisma.PrismaClientKnownRequestError && caught.code === "P2002") {
            const won = await fullOf(orderId);
            if (won) return { invoice: viewOf(won), created: false };
        }
        throw caught;
    }
}

/** The full invoice of a check, and the rectifying ones after it, for the till. Another venue's device finds nothing. */
export async function invoicesOfOrder(orderId: string, actor: Actor): Promise<InvoiceView[]> {
    const order = await prisma.hospitalityOrder.findUnique({ where: { id: orderId }, select: { venueId: true } });
    if (!order) throw new HospitalityRefusal("orders.gone");
    ownVenue(actor, order.venueId);
    const rows = await prisma.hospitalityInvoice.findMany({ where: { orderId }, orderBy: { issuedAt: "asc" }, take: 50 });
    const full = rows.find((r) => r.kind === "full");
    return rows.map((r) => viewOf(r, r.kind === "rectifying" ? (full?.number ?? null) : null));
}

/** An invoice behind its page's token; null for a token that names none. */
export async function invoiceByToken(token: string): Promise<InvoiceView | null> {
    if (!TOKEN.test(token)) return null;
    const row = await prisma.hospitalityInvoice.findUnique({ where: { token } });
    return row ? withCorrects(row) : null;
}

/** What the receipt page offers about an invoice for the check behind its token. */
export interface InvoiceOffer {
    /** The page of the full invoice already issued. */
    readonly token: string | null;
    readonly number: string | null;
    /** A request is still taken from the receipt. */
    readonly open: boolean;
    /** The last day it is ("2026-12-31"), when there is one. */
    readonly until: string | null;
}

/** Whether the receipt behind `receiptToken` may still ask for a full invoice, or has one. Null: no paid check. */
export async function invoiceOffer(receiptToken: string, now: Date = new Date()): Promise<InvoiceOffer | null> {
    if (!TOKEN.test(receiptToken)) return null;
    const order = await prisma.hospitalityOrder.findUnique({
        where: { receiptToken },
        select: { id: true, venueId: true, status: true, closedAt: true, _count: { select: { refunds: true } } }
    });
    if (!order || order.status !== "paid") return null;
    const issued = await fullOf(order.id);
    if (issued) return { token: issued.token, number: issued.number, open: false, until: null };
    const venue = await prisma.hospitalityVenue.findUnique({
        where: { id: order.venueId },
        select: { name: true, businessName: true, taxId: true, address: true, invoiceRequestDays: true, timeZone: true, country: true }
    });
    if (!venue || !venueReady(venue) || order._count.refunds > 0 || !order.closedAt) return { token: null, number: null, open: false, until: null };
    const zone = venueZone(venue);
    const open = canRequest(order.closedAt, venue.invoiceRequestDays, zone, now);
    return { token: null, number: null, open, until: open ? lastRequestDay(order.closedAt, venue.invoiceRequestDays, zone) : null };
}

/**
 * The customer's own request from the receipt: the invoice already issued for
 * that check, or a new one while the venue still takes requests.
 */
export async function requestInvoice(receiptToken: string, customer: CustomerInput, now: Date = new Date()): Promise<InvoiceView> {
    if (!TOKEN.test(receiptToken)) throw new HospitalityRefusal("invoice.gone");
    const order = await prisma.hospitalityOrder.findUnique({ where: { receiptToken }, select: { id: true, status: true } });
    if (!order || order.status !== "paid") throw new HospitalityRefusal("invoice.gone");
    const issued = await fullOf(order.id);
    if (issued) return viewOf(issued);
    const offer = await invoiceOffer(receiptToken, now);
    if (!offer?.open) throw new HospitalityRefusal("invoice.closed");
    return (await issueInvoice(order.id, customer, { kind: "guest" })).invoice;
}

/** The words an invoice prints and shows with, in the reader's language. */
export function invoiceWords(t: HospitalityTranslator): InvoiceWords {
    return {
        fullTitle: t("invoice.doc.fullTitle"),
        rectifyingTitle: t("invoice.doc.rectifyingTitle"),
        number: t("invoice.doc.number"),
        date: t("invoice.doc.date"),
        replaces: t("invoice.doc.replaces"),
        rectifies: t("invoice.doc.rectifies"),
        customer: t("invoice.doc.customer"),
        taxId: t("invoice.doc.taxId"),
        givenBack: t("invoice.doc.givenBack"),
        discount: t("print.order.discount"),
        service: t("order.service"),
        tax: (rate) => t("print.order.tax", { rate })
    };
}

/** The address of an invoice's printable page, on the Polaris domain. */
async function invoiceLink(token: string): Promise<string | null> {
    try {
        const base = await host.domainService.appBaseUrl();
        return `${base.replace(/\/+$/, "")}/hospitality-link/f/${token}`;
    } catch {
        return null;
    }
}

/**
 * An invoice on the till printer, with a QR to its page. Printed once per
 * invoice however often it is asked; `again` prints a copy.
 */
export async function printInvoice(invoiceId: string, actor: Actor, again: boolean): Promise<PrintOutcome> {
    const row = await prisma.hospitalityInvoice.findUnique({ where: { id: invoiceId } });
    if (!row) throw new HospitalityRefusal("invoice.gone");
    ownVenue(actor, row.venueId);
    const venue = await prisma.hospitalityVenue.findUnique({ where: { id: row.venueId }, select: { country: true } });
    const [t, locale, view] = await Promise.all([hospitalityT(), ticketLocale(venue?.country), withCorrects(row)]);
    const document = invoiceTicket({ invoice: view, locale, words: invoiceWords(t), qr: await invoiceLink(row.token) });
    return printOnTill(row.venueId, document, again ? `invoice:${invoiceId}:${randomUUID()}` : `invoice:${invoiceId}`);
}

/** An invoice behind its page's token with the zone its venue keeps time in; null for a token that names none. */
export async function invoicePage(token: string): Promise<{ invoice: InvoiceView; zone: string } | null> {
    if (!TOKEN.test(token)) return null;
    const row = await prisma.hospitalityInvoice.findUnique({ where: { token } });
    if (!row) return null;
    const [invoice, venue] = await Promise.all([withCorrects(row), prisma.hospitalityVenue.findUnique({ where: { id: row.venueId }, select: { timeZone: true, country: true } })]);
    return { invoice, zone: venueZone(venue ?? {}) };
}

/**
 * The rectifying invoice for money just given back on a check that has a full
 * invoice, inside the refund's own transaction: the refund and its invoice
 * exist together or not at all. `given` is what went back without its tip,
 * `lineIds` the lines when it was by item. Nothing when the check has no full
 * invoice, or nothing is left on it to correct.
 */
export async function rectifyRefund(
    tx: Prisma.TransactionClient,
    input: { orderId: string; refundId: string; given: number; lineIds: readonly string[]; lines: ReadonlyArray<Parameters<typeof lineTotal>[0] & { id: string; taxRateBp: number }> },
    actor: Actor
): Promise<string | null> {
    const full = await tx.hospitalityInvoice.findFirst({ where: { orderId: input.orderId, kind: "full" } });
    if (!full || input.given <= 0) return null;
    const before = await tx.hospitalityInvoice.findMany({ where: { correctsId: full.id }, select: { taxes: true }, take: 500 });
    const left = leftByRate(asArray<TaxShare>(full.taxes), before.flatMap((r) => asArray<TaxShare>(r.taxes)));
    const chosen = new Set(input.lineIds);
    const given = new Map<number, number>();
    for (const l of input.lines) if (chosen.has(l.id)) given.set(l.taxRateBp, (given.get(l.taxRateBp) ?? 0) + lineTotal(l));
    const draft = rectifyingDraft({ amount: input.given, left, given });
    if (!draft) return null;
    const venue = await tx.hospitalityVenue.findUniqueOrThrow({ where: { id: full.venueId }, select: { invoicePrefix: true, timeZone: true, country: true } });
    const year = seriesYear(venue);
    const n = await nextNumber(tx, seriesKey(full.venueId, "rectifying", year));
    const number = invoiceNumber(rectifyingPrefix(venue.invoicePrefix || "F"), year, n);
    const id = randomUUID();
    await tx.hospitalityInvoice.create({
        data: {
            id,
            venueId: full.venueId,
            orderId: input.orderId,
            kind: "rectifying",
            number,
            year,
            replacesTicketNo: full.replacesTicketNo,
            correctsId: full.id,
            refundId: input.refundId,
            customerName: full.customerName,
            customerTaxId: full.customerTaxId,
            customerAddress: full.customerAddress,
            customerPostcode: full.customerPostcode,
            customerCity: full.customerCity,
            customerCountry: full.customerCountry,
            customerEmail: full.customerEmail,
            seller: full.seller as Prisma.InputJsonValue,
            lines: draft.lines as unknown as Prisma.InputJsonValue,
            adjustments: [],
            taxes: draft.taxes as unknown as Prisma.InputJsonValue,
            total: draft.total,
            currency: full.currency,
            token: newToken(),
            via: "staff",
            byName: actor.name
        }
    });
    await audit(tx, actor, { venueId: full.venueId, orderId: input.orderId, subjectId: id, kind: "invoice.rectify", payload: { number, corrects: full.number, total: draft.total, refundId: input.refundId } });
    return number;
}

/** One invoice in the book, as the reports screen lists it. */
export interface BookRow {
    readonly id: string;
    readonly kind: InvoiceKind;
    readonly number: string;
    readonly issuedAt: string;
    readonly replaces: string;
    readonly customerName: string;
    readonly customerTaxId: string;
    readonly customerCountry: string;
    readonly taxes: readonly TaxShare[];
    readonly total: number;
    readonly token: string;
}

export interface InvoiceBook {
    readonly venue: { readonly id: string; readonly name: string; readonly currency: string; readonly zone: string };
    readonly from: string;
    readonly to: string;
    readonly invoices: BookRow[];
    /** More were issued than one read carries: the export says so. */
    readonly capped: boolean;
}

/** The most invoices one read of the book carries. */
export const BOOK_CAP = 10_000;

/** The invoices a venue issued over a report's period, in the order they were numbered. */
export async function readInvoiceBook(input: ReportInput, now: Date = new Date(), shelf: Prisma.HospitalityVenueWhereInput = {}): Promise<InvoiceBook | null> {
    const venue = await reportVenue(input.venueId, input.zone, shelf);
    if (!venue) {
        if (input.venueId) throw new HospitalityRefusal("orders.gone");
        return null;
    }
    const range = resolveRange(input, venue.zone, now, venue.dayEndsAt);
    const rows = await prisma.hospitalityInvoice.findMany({
        where: { venueId: venue.id, issuedAt: { gte: range.start, lt: range.end } },
        orderBy: [{ issuedAt: "asc" }, { number: "asc" }],
        take: BOOK_CAP + 1
    });
    const full = new Map(rows.filter((r) => r.kind === "full").map((r) => [r.id, r.number]));
    const missing = [...new Set(rows.flatMap((r) => (r.correctsId && !full.has(r.correctsId) ? [r.correctsId] : [])))];
    if (missing.length > 0) {
        for (const r of await prisma.hospitalityInvoice.findMany({ where: { id: { in: missing } }, select: { id: true, number: true } })) full.set(r.id, r.number);
    }
    return {
        venue: { id: venue.id, name: venue.name, currency: venue.currency, zone: venue.zone },
        from: range.from,
        to: range.to,
        capped: rows.length > BOOK_CAP,
        invoices: rows.slice(0, BOOK_CAP).map((r) => ({
            id: r.id,
            kind: r.kind === "rectifying" ? "rectifying" : "full",
            number: r.number,
            issuedAt: r.issuedAt.toISOString(),
            replaces: r.kind === "rectifying" ? ((r.correctsId && full.get(r.correctsId)) ?? "") : r.replacesTicketNo,
            customerName: r.customerName,
            customerTaxId: r.customerTaxId,
            customerCountry: r.customerCountry,
            taxes: asArray<TaxShare>(r.taxes),
            total: r.total,
            token: r.token
        }))
    };
}

/** Most invoices one page of the API carries. */
export const INVOICE_PAGE_MAX = 100;

/**
 * Issued invoices, in the order they were issued, a page at a time: what an
 * accounting system copies. Each one whole (lines, taxes, customer, seller).
 * `after` is the last one the caller has: issued later, or at the same
 * instant with a later id. Invoices are never changed, so nothing comes round
 * twice.
 */
export async function readInvoicePage(query: {
    venueId: string | null;
    /** The key's owner; only the venues on their shelf are read. */
    userId: string;
    from: string | null;
    to: string | null;
    take: number;
    after: { t: string; i: string } | null;
}): Promise<{ invoices: Array<InvoiceView & { venueId: string; orderId: string }>; more: boolean }> {
    const after = query.after ? new Date(query.after.t) : null;
    const venue = await venueFilter(query.venueId, query.userId);
    const rows = await prisma.hospitalityInvoice.findMany({
        where: {
            AND: [
                {
                    ...venue,
                    ...(query.from || query.to ? { issuedAt: { ...(query.from ? { gte: new Date(query.from) } : {}), ...(query.to ? { lt: new Date(query.to) } : {}) } } : {})
                },
                after && query.after ? { OR: [{ issuedAt: { gt: after } }, { issuedAt: after, id: { gt: query.after.i } }] } : {}
            ]
        },
        orderBy: [{ issuedAt: "asc" }, { id: "asc" }],
        take: query.take + 1
    });
    const page = rows.slice(0, query.take);
    const corrects = [...new Set(page.flatMap((r) => (r.correctsId ? [r.correctsId] : [])))];
    const numbers = corrects.length
        ? new Map((await prisma.hospitalityInvoice.findMany({ where: { id: { in: corrects } }, select: { id: true, number: true } })).map((r) => [r.id, r.number]))
        : new Map<string, string>();
    return {
        invoices: page.map((r) => ({ ...viewOf(r, r.correctsId ? (numbers.get(r.correctsId) ?? null) : null), venueId: r.venueId, orderId: r.orderId })),
        more: rows.length > query.take
    };
}

/** One invoice by its id, whole; null for an id that is no invoice. */
export async function readInvoice(id: string): Promise<(InvoiceView & { venueId: string; orderId: string }) | null> {
    const row = await prisma.hospitalityInvoice.findUnique({ where: { id } });
    return row ? { ...(await withCorrects(row)), venueId: row.venueId, orderId: row.orderId } : null;
}
