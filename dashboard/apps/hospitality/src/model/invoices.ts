/**
 * Full invoices (factura completa) of paid checks: who may be invoiced, what
 * the invoice says, when a customer may still ask for one, the paper it
 * prints as and the book of invoices issued.
 *
 * - A full invoice replaces the simplified ticket the check was paid with
 *   (a "factura sustitutiva", RD 1619/2012 art. 15): it names that ticket and
 *   carries the same lines, the same total and the same tax per rate - the
 *   sums come from `orderTotals`, so the invoice never disagrees with the till.
 * - Money given back after a full invoice is answered by a rectifying invoice
 *   (art. 15 too): negative amounts, each rate's share of what went back,
 *   never more than the invoice has left at that rate.
 * - The customer's tax id: a Spanish NIF (DNI), NIE or CIF is checked against
 *   its control character; an EU VAT number is taken by its shape alone (only
 *   the issuing state can tell whether it exists); elsewhere any short code.
 * - The window to ask from the receipt's QR closes, unless the venue says
 *   otherwise, at the end of the month after the one the check was paid in.
 *   Art. 11 has an invoice to a business issued before the 16th of the month
 *   after the sale; ending the window two weeks after that keeps every request
 *   the venue has to answer, and a month-end is the one date a guest and a
 *   bookkeeper both remember. A venue that wants less (or none online at all)
 *   says so in its settings; the till can always issue one.
 *
 * Nothing here signs an invoice or sends it to a tax agency.
 *
 * Pure: amounts in cents, rates in basis points, words passed in translated.
 */

import { clockAt, venueZone } from "./availability";
import { allocate, lineTotal, orderTotals, taxInside, unitWithModifiers, type Discount, type PricedLine, type TaxShare } from "./pricing";
import type { TicketDocumentInput } from "./print-contract";
import { addDays, dayStart, localDay } from "./report-ranges";
import type { ReportCell, ReportSheet } from "./report-xlsx";

export type TaxIdKind = "nif" | "nie" | "cif" | "vat" | "other";

const CONTROL = "TRWAGMYFPDXBNJZSQVHLCKE";
const CIF_LETTERS = "JABCDEFGHI";
/** Member states' VAT prefixes (Greece is EL; XI is Northern Ireland). */
const EU_VAT = /^(AT|BE|BG|CY|CZ|DE|DK|EE|EL|ES|FI|FR|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK|XI)[A-Z0-9+*]{2,12}$/;

/** A tax id as it is stored: capitals, no spaces, dots, dashes or slashes. */
export function normalizeTaxId(raw: string): string {
    return raw.toUpperCase().replace(/[\s.\-/]/g, "");
}

/** DNI "12345678Z", or the 7 digits of a K, L or M NIF, against its letter. */
function dniOk(digits: string, letter: string): boolean {
    return CONTROL[Number(digits) % 23] === letter;
}

/** A CIF's control: a digit or a letter, as its first letter says. */
function cifOk(id: string): boolean {
    const digits = id.slice(1, 8);
    let sum = 0;
    for (let i = 0; i < 7; i += 1) {
        const d = Number(digits[i]);
        if (i % 2 === 1) sum += d;
        else {
            const twice = d * 2;
            sum += Math.floor(twice / 10) + (twice % 10);
        }
    }
    const control = (10 - (sum % 10)) % 10;
    const given = id[8] ?? "";
    const first = id[0] ?? "";
    const asLetter = CIF_LETTERS[control];
    const asDigit = String(control);
    if ("PQRSNW".includes(first)) return given === asLetter;
    if ("ABEH".includes(first)) return given === asDigit;
    return given === asLetter || given === asDigit;
}

/** The Spanish kind of an id already normalized, or null when it is not a valid one. */
export function spanishTaxId(id: string): "nif" | "nie" | "cif" | null {
    if (/^\d{8}[A-Z]$/.test(id)) return dniOk(id.slice(0, 8), id[8] ?? "") ? "nif" : null;
    if (/^[KLM]\d{7}[A-Z]$/.test(id)) return dniOk(id.slice(1, 8), id[8] ?? "") ? "nif" : null;
    if (/^[XYZ]\d{7}[A-Z]$/.test(id)) return dniOk(`${"XYZ".indexOf(id[0] ?? "")}${id.slice(1, 8)}`, id[8] ?? "") ? "nie" : null;
    if (/^[ABCDEFGHJNPQRSUVW]\d{7}[0-9A-J]$/.test(id)) return cifOk(id) ? "cif" : null;
    return null;
}

/** Shaped like a Spanish id (so a wrong control character is a typo, not a foreign number). */
function looksSpanish(id: string): boolean {
    return /^(\d{8}|[KLMXYZ]\d{7})[A-Z]$/.test(id) || /^[ABCDEFGHJNPQRSUVW]\d{7}[0-9A-J]$/.test(id);
}

/**
 * What kind of tax id `raw` is for a customer in `country` (ISO, "ES"), or null
 * when it cannot be one: a Spanish id with the wrong control character, or
 * anything but a valid Spanish id or an EU VAT number for a customer in Spain.
 */
export function taxIdKind(raw: string, country: string): TaxIdKind | null {
    const id = normalizeTaxId(raw);
    const bare = id.startsWith("ES") ? id.slice(2) : id;
    const spanish = spanishTaxId(bare);
    if (spanish) return spanish;
    if (looksSpanish(bare)) return null;
    if (EU_VAT.test(id) && !id.startsWith("ES")) return "vat";
    if (country.toUpperCase() === "ES") return null;
    return /^[A-Z0-9]{3,20}$/.test(id) ? "other" : null;
}

/** The year a series counts in: the one on the venue's own clock, not the server's. */
export function seriesYear(venue: { readonly timeZone?: string | null; readonly country?: string | null }, at: number = Date.now()): number {
    return Number(clockAt(at, venueZone(venue, Intl.DateTimeFormat().resolvedOptions().timeZone)).date.slice(0, 4));
}

/** "F2026-000001": the series' prefix, its year, the number in six digits. */
export function invoiceNumber(prefix: string, year: number, n: number): string {
    return `${prefix}${year}-${String(n).padStart(6, "0")}`;
}

/** The counter of a venue's full (or rectifying) invoices of one year. */
export function seriesKey(venueId: string, kind: InvoiceKind, year: number): string {
    return `${venueId}:${kind === "full" ? "invoice" : "invoice-r"}:${year}`;
}

/** A rectifying invoice's prefix: the full series' own, with an R. */
export function rectifyingPrefix(prefix: string): string {
    return `${prefix}R`;
}

/**
 * When a customer may no longer ask for the invoice from the receipt: the
 * venue's `days` after paying, or by default the first instant of the second
 * month after the one it was paid in (in the venue's zone). Null: never online.
 */
export function requestDeadline(closedAt: Date, days: number | null | undefined, zone: string): Date | null {
    if (days === 0) return null;
    if (typeof days === "number" && days > 0) return new Date(closedAt.getTime() + days * 86_400_000);
    const paid = localDay(closedAt, zone);
    const [year, month] = [Number(paid.slice(0, 4)), Number(paid.slice(5, 7))];
    const after = month + 2 > 12 ? `${year + 1}-${String(month + 2 - 12).padStart(2, "0")}-01` : `${year}-${String(month + 2).padStart(2, "0")}-01`;
    return dayStart(after, zone);
}

/** Whether a check paid at `closedAt` can still be invoiced from its receipt at `now`. */
export function canRequest(closedAt: Date | null, days: number | null | undefined, zone: string, now: Date = new Date()): boolean {
    if (!closedAt) return false;
    const until = requestDeadline(closedAt, days, zone);
    return until !== null && now.getTime() < until.getTime();
}

/** The last day a request is taken, for the receipt page to say ("until 31/12"). */
export function lastRequestDay(closedAt: Date, days: number | null | undefined, zone: string): string | null {
    const until = requestDeadline(closedAt, days, zone);
    return until ? addDays(localDay(until, zone), -1) : null;
}

export type InvoiceKind = "full" | "rectifying";

export interface InvoiceLine {
    readonly name: string;
    readonly quantity: number;
    /** One unit as charged (tax included when the check's prices include it). */
    readonly unitPrice: number;
    /** One unit before tax. */
    readonly unitNet: number;
    /** The line as charged, after its own discount. */
    readonly total: number;
    readonly taxRateBp: number;
}

export interface InvoiceAdjustment {
    readonly kind: "discount" | "service";
    readonly label: string;
    readonly amount: number;
}

export interface InvoiceDraft {
    readonly lines: InvoiceLine[];
    readonly adjustments: InvoiceAdjustment[];
    readonly taxes: TaxShare[];
    readonly total: number;
}

export interface DraftOrder {
    readonly lines: ReadonlyArray<PricedLine & { readonly name: string; readonly setOf?: string | null }>;
    readonly discount: Discount | null;
    readonly taxIncluded: boolean;
    readonly serviceBp: number;
}

/** The invoice of a paid check: its lines as charged, its discount and service, the tax per rate. */
export function invoiceDraft(order: DraftOrder): InvoiceDraft {
    const live = order.lines.filter((l) => l.status !== "void");
    const totals = orderTotals(live, order.discount, order.taxIncluded, order.serviceBp);
    // A set menu is one line at its price, its dishes already named in it: a dish of its own costs nothing.
    const lines = live.filter((l) => !l.setOf).map((l) => {
        const unit = unitWithModifiers(l);
        const extras = (l.modifiers ?? []).map((m) => m.name).filter(Boolean);
        return {
            name: extras.length > 0 ? `${l.name} (${extras.join(", ")})` : l.name,
            quantity: l.quantity,
            unitPrice: unit,
            unitNet: order.taxIncluded ? taxInside(unit, l.taxRateBp).base : unit,
            total: lineTotal(l),
            taxRateBp: l.taxRateBp
        };
    });
    const adjustments: InvoiceAdjustment[] = [
        ...(totals.orderDiscount > 0 ? [{ kind: "discount" as const, label: order.discount?.reason ?? "", amount: -totals.orderDiscount }] : []),
        ...(totals.service > 0 ? [{ kind: "service" as const, label: "", amount: totals.service }] : [])
    ];
    return { lines, adjustments, taxes: totals.taxes.map((x) => ({ rateBp: x.rateBp, base: x.base, amount: x.amount })), total: totals.total };
}

/** What each rate still holds of an invoice once its rectifying ones are taken off, tax included. */
export function leftByRate(taxes: readonly TaxShare[], rectified: readonly TaxShare[]): Map<number, number> {
    const left = new Map<number, number>();
    for (const x of taxes) left.set(x.rateBp, (left.get(x.rateBp) ?? 0) + x.base + x.amount);
    for (const x of rectified) left.set(x.rateBp, (left.get(x.rateBp) ?? 0) + x.base + x.amount);
    return left;
}

/**
 * The rectifying invoice for `amount` given back: shared over the rates by
 * the lines given back when there are any (`given`, tax included, per rate),
 * else by what each rate has left; never more than is left. Amounts negative.
 */
export function rectifyingDraft(input: { amount: number; left: Map<number, number>; given?: Map<number, number> }): InvoiceDraft | null {
    const left = [...input.left.entries()].filter(([, v]) => v > 0).sort((a, b) => b[0] - a[0]);
    const room = left.reduce((s, [, v]) => s + v, 0);
    const amount = Math.min(Math.max(0, Math.round(input.amount)), room);
    if (amount === 0) return null;
    const given = input.given && [...input.given.values()].some((v) => v > 0) ? input.given : null;
    const weights = left.map(([rate, v]) => (given ? Math.min(given.get(rate) ?? 0, v) : v));
    const shares = allocate(amount, weights.some((w) => w > 0) ? weights : left.map(([, v]) => v));
    const rows = left.map(([rateBp], i) => ({ rateBp, gross: shares[i] ?? 0 })).filter((r) => r.gross > 0);
    const taxes = rows.map((r) => {
        const inside = taxInside(r.gross, r.rateBp);
        return { rateBp: r.rateBp, base: -inside.base, amount: -inside.amount };
    });
    const lines = rows.map((r) => ({ name: "", quantity: 1, unitPrice: -r.gross, unitNet: -taxInside(r.gross, r.rateBp).base, total: -r.gross, taxRateBp: r.rateBp }));
    return { lines, adjustments: [], taxes, total: -amount };
}

export interface InvoiceCustomer {
    readonly name: string;
    readonly taxId: string;
    readonly address: string;
    readonly postcode: string;
    readonly city: string;
    readonly country: string;
    readonly email?: string;
}

export interface InvoiceSeller {
    readonly name: string;
    readonly businessName: string;
    readonly taxId: string;
    readonly address: string;
}

/** An issued invoice as the paper, the page and the book read it. */
export interface InvoiceView {
    readonly id: string;
    readonly kind: InvoiceKind;
    readonly number: string;
    readonly issuedAt: string;
    readonly replacesTicketNo: string;
    /** The number of the full invoice a rectifying one corrects. */
    readonly correctsNumber: string | null;
    readonly customer: InvoiceCustomer;
    readonly seller: InvoiceSeller;
    readonly lines: readonly InvoiceLine[];
    readonly adjustments: readonly InvoiceAdjustment[];
    readonly taxes: readonly TaxShare[];
    readonly total: number;
    readonly currency: string;
    readonly token: string;
    readonly via: string;
}

export interface InvoiceWords {
    readonly fullTitle: string;
    readonly rectifyingTitle: string;
    readonly number: string;
    readonly date: string;
    readonly replaces: string;
    readonly rectifies: string;
    readonly customer: string;
    readonly taxId: string;
    readonly givenBack: string;
    readonly discount: string;
    readonly service: string;
    /** "VAT 10 %": the rate is passed already formatted. */
    readonly tax: (rate: string) => string;
}

function percent(locale: string, rateBp: number): string {
    return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 }).format(rateBp / 10_000);
}

/** The customer's address in printed lines: street, then postcode and city, then country. */
export function customerLines(c: InvoiceCustomer): string[] {
    return [c.address, [c.postcode, c.city].filter(Boolean).join(" "), c.country].map((x) => x.trim()).filter(Boolean);
}

/** A line's name as printed: a rectifying line with none says what it is. */
export function lineName(line: InvoiceLine, words: Pick<InvoiceWords, "givenBack">): string {
    return line.name || words.givenBack;
}

/**
 * The invoice on the receipt printer. It goes as a "receipt" document - the
 * same layout, and every printer layer in the field takes that kind - with the
 * invoice's own title, numbers and the customer's data in its header and meta.
 */
export function invoiceTicket(input: { invoice: InvoiceView; locale: string; words: InvoiceWords; qr?: string | null }): TicketDocumentInput {
    const { invoice, words, locale } = input;
    const s = invoice.seller;
    const when = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(new Date(invoice.issuedAt));
    const header = [
        { text: s.businessName || s.name, bold: true, align: "center" as const },
        ...(s.businessName && s.businessName !== s.name ? [{ text: s.name, align: "center" as const }] : []),
        ...(s.taxId ? [{ text: s.taxId, align: "center" as const }] : []),
        ...s.address.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 4).map((text) => ({ text, align: "center" as const })),
        { text: invoice.kind === "full" ? words.fullTitle : words.rectifyingTitle, bold: true, large: true, align: "center" as const }
    ];
    const meta = [
        { label: words.number, value: invoice.number },
        { label: words.date, value: when },
        ...(invoice.kind === "full" && invoice.replacesTicketNo ? [{ label: words.replaces, value: invoice.replacesTicketNo }] : []),
        ...(invoice.kind === "rectifying" && invoice.correctsNumber ? [{ label: words.rectifies, value: invoice.correctsNumber }] : []),
        { label: words.customer, value: invoice.customer.name.slice(0, 120) },
        { label: words.taxId, value: invoice.customer.taxId },
        ...customerLines(invoice.customer).slice(0, 3).map((value) => ({ label: "", value: value.slice(0, 120) }))
    ];
    const subtotal = invoice.lines.reduce((s2, l) => s2 + l.total, 0);
    return {
        version: 1,
        kind: "receipt",
        currency: invoice.currency,
        locale,
        header,
        meta,
        lines: invoice.lines.map((l) => ({ quantity: l.quantity, name: lineName(l, words).slice(0, 500), unitPrice: l.unitPrice, total: l.total })),
        totals: {
            subtotal,
            discounts: invoice.adjustments.map((a) => ({ label: a.label || (a.kind === "discount" ? words.discount : words.service), amount: a.amount })),
            total: invoice.total,
            taxes: invoice.taxes.map((x) => ({ label: words.tax(percent(locale, x.rateBp)), rateBp: x.rateBp, base: x.base, amount: x.amount }))
        },
        ...(input.qr ? { qr: input.qr } : {}),
        openDrawer: false
    };
}

/** The headings of the book of invoices issued. */
export interface BookWords {
    readonly sheet: string;
    readonly date: string;
    readonly number: string;
    readonly kindHeading: string;
    readonly kind: (kind: InvoiceKind) => string;
    readonly replaces: string;
    readonly customer: string;
    readonly taxId: string;
    readonly country: string;
    readonly base: string;
    readonly rate: string;
    readonly tax: string;
    readonly total: string;
}

/** One row of the book. */
export interface BookEntry {
    readonly number: string;
    readonly kind: InvoiceKind;
    readonly issuedAt: string;
    readonly replaces: string;
    readonly customerName: string;
    readonly customerTaxId: string;
    readonly customerCountry: string;
    readonly taxes: readonly TaxShare[];
    readonly total: number;
}

/**
 * The book of invoices issued (libro registro de facturas expedidas), one row
 * per invoice and rate, in the order they were numbered: date in the venue's
 * zone, number, what it replaces or corrects, customer, base, rate, tax and
 * the rate's total. An invoice with no tax (a zero total) still has its row.
 */
export function invoiceBook(entries: readonly BookEntry[], words: BookWords, zone: string): ReportSheet {
    const money = (cents: number): ReportCell => ({ cents });
    const rows: ReportCell[][] = [];
    for (const e of entries) {
        const day = localDay(new Date(e.issuedAt), zone);
        const rates = e.taxes.length > 0 ? e.taxes : [{ rateBp: 0, base: e.total, amount: 0 }];
        for (const x of rates) {
            rows.push([day, e.number, words.kind(e.kind), e.replaces, e.customerName, e.customerTaxId, e.customerCountry, money(x.base), x.rateBp / 100, money(x.amount), money(x.base + x.amount)]);
        }
    }
    return {
        name: words.sheet,
        header: [words.date, words.number, words.kindHeading, words.replaces, words.customer, words.taxId, words.country, words.base, words.rate, words.tax, words.total],
        rows
    };
}
