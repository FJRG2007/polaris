/**
 * The checks a read receipt goes through before any of it is offered.
 *
 * Each one holds a value back for a person to confirm rather than correcting
 * it: a check that repairs the value and then approves the repair is not a
 * check. What survives every check is in `fields`; the rest is in `review`.
 *
 * - The total against its own line items (relative, ported from the owner's own receipt reader).
 * - Each VAT rate's base times the rate against its tax.
 * - Both parties' tax ids against their check digits.
 * - Who the supplier is: never the recipient itself, the till software's
 *   vendor, the payment processor, or a product brand.
 * - Two reads of the same document against each other.
 */

import type { ParsedReceipt } from "./parse.js";
import { checkTaxId, normalizeTaxId } from "../tax-ids.js";
import type { ReadSource, ReadWarning } from "../types.js";
import type { ReceiptFields, ReceiptRead, ReceiptReview, ReceiptTax } from "./schema.js";

// The total against its lines. Ported from the owner's own receipt reader, including why it is loose:
// a shop ticket's lines add up exactly, an invoice's very often do not, and
// legitimately (a free add-on, a skipped discount line, a bundle itemised).
// A cent-level check called three of six real, correctly read invoices bad.
// What it is for is a read that fell apart, which is an order of magnitude
// out, so the comparison is relative and the exact match is the fast path.
const TOTAL_TOLERANCE = 0.02;
const TOTAL_RELATIVE_TOLERANCE = 0.35;

/**
 * Whether the total and the line items have anything to do with each other.
 * @returns The sum of the lines when they contradict the total, else null.
 */
export function sumMismatch(fields: ReceiptFields): number | null {
    if (fields.total === undefined) return null;
    const items = fields.items ?? [];
    const priced = items.filter((item) => item.total !== undefined);
    // Nothing to contradict the total: an itemless ticket is normal.
    if (priced.length === 0 || priced.length !== items.length) return null;
    const sum = priced.reduce((acc, item) => acc + (item.total ?? 0), 0);
    // The lines may add up to the total, to the total before tax, or to the
    // printed subtotal: all three are how a document gets laid out.
    const targets = [
        Math.abs(fields.total),
        fields.taxAmount !== undefined ? Math.abs(fields.total - fields.taxAmount) : null,
        fields.subtotal !== undefined ? Math.abs(fields.subtotal) : null
    ].filter((value): value is number => value !== null);
    const matches = targets.some((target) => {
        const gap = Math.abs(Math.abs(sum) - target);
        return gap <= TOTAL_TOLERANCE || (target > 0 && gap / target <= TOTAL_RELATIVE_TOLERANCE);
    });
    return matches ? null : Math.round(sum * 100) / 100;
}

/**
 * Whether a VAT row's base times its rate is its tax. Rounding per line moves
 * the printed tax by a few cents on a long invoice, so the tolerance grows with
 * the base; a misread digit moves it far more.
 */
export function taxRowAgrees(row: ReceiptTax): boolean | null {
    if (row.base === undefined || row.amount === undefined) return null;
    const expected = (row.base * row.rate) / 100;
    return Math.abs(expected - row.amount) <= 0.02 + 0.002 * Math.abs(row.base);
}

/** Who the venue or business reading its own documents is, so it is never filed as its own supplier. */
export interface ReceiptOwner {
    names?: readonly string[];
    taxIds?: readonly string[];
}

export interface ReceiptContext {
    /** The engine that produced the text or the picture read. */
    source: ReadSource;
    warnings?: readonly ReadWarning[];
    /** The document's lines, when it was read as text: used to place the supplier on the page. */
    lines?: readonly string[];
    owner?: ReceiptOwner;
}

/** Lower case, no accents, no punctuation, single spaces: how two names are compared. */
export function comparableName(text: string): string {
    return text
        .toLowerCase()
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/[^a-z0-9]+/g, " ")
        .replace(/\b(s ?l|s ?a|s ?l ?u|s ?c|c ?b|ltd|llc|inc|gmbh|sas|srl)\b/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

// Card schemes, acquirers and payment terminals whose name a card slip prints
// beside the shop's. Whole words only, so a shop that merely contains one of
// these letters is not caught.
const PAYMENT_PROCESSORS = [
    "redsys", "servired", "stripe", "sumup", "adyen", "paypal", "square", "worldline", "ingenico",
    "getnet", "global payments", "comercia global payments", "paycomet", "viva wallet", "mollie",
    "klarna", "verifone", "nexi", "clover", "zettle", "izettle", "bizum", "visa", "mastercard",
    "american express", "amex", "maestro", "euro 6000", "cecabank", "dojo", "teya", "myPOS"
].map((name) => comparableName(name));

// Till and invoicing software printed at the foot of a ticket or invoice.
const SOFTWARE_VENDORS = [
    "revo xef", "revo", "agora", "glop", "icg", "last app", "lightspeed", "toast", "tiller", "hosteltactil",
    "camarero10", "numier", "tpvfacil", "holded", "factusol", "contasol", "billin", "quipu", "loyverse",
    "storyous", "sumup pos", "square pos", "cuentica", "facturadirecta", "a3erp", "sage", "odoo", "zoho invoice"
].map((name) => comparableName(name));

/** A line that names who made the software rather than who sold the goods. */
const SOFTWARE_MARKER = /\b(software|powered by|desarrollado por|programa|developed by|tpv|pos system|facturado con|made with)\b|www\.|https?:\/\//i;

function hasWord(haystack: string, word: string): boolean {
    if (!word) return false;
    return ` ${haystack} `.includes(` ${word} `);
}

/** Which wrong party the supplier read looks like, if any. */
export function supplierRole(fields: ReceiptFields, context: Pick<ReceiptContext, "lines" | "owner">): ReceiptReview["detail"] | null {
    const merchant = fields.merchant ? comparableName(fields.merchant) : "";
    const merchantId = fields.merchantTaxId ? normalizeTaxId(fields.merchantTaxId) : "";

    const ownIds = (context.owner?.taxIds ?? []).map(normalizeTaxId).filter(Boolean);
    const ownNames = (context.owner?.names ?? []).map(comparableName).filter(Boolean);
    const recipientId = fields.recipientTaxId ? normalizeTaxId(fields.recipientTaxId) : "";
    const recipient = fields.recipient ? comparableName(fields.recipient) : "";
    const sameId = (a: string, b: string) => a !== "" && b !== "" && (a === b || a.endsWith(b) || b.endsWith(a));
    if (merchantId && (ownIds.some((id) => sameId(id, merchantId)) || sameId(recipientId, merchantId))) return "recipient";
    if (merchant && (ownNames.includes(merchant) || merchant === recipient)) return "recipient";
    if (!merchant) return null;

    if (PAYMENT_PROCESSORS.some((name) => merchant === name || hasWord(merchant, name))) return "payment-processor";
    if (SOFTWARE_VENDORS.some((name) => merchant === name || (name.includes(" ") && hasWord(merchant, name)))) return "software-vendor";
    // Placed on the page: every line that names it is a software credit.
    const naming = (context.lines ?? []).filter((line) => comparableName(line).includes(merchant));
    if (naming.length > 0 && naming.every((line) => SOFTWARE_MARKER.test(line))) return "software-vendor";

    // A brand: the supplier's whole name is part of a product line it sold.
    if (merchant.length >= 3 && (fields.items ?? []).some((item) => hasWord(comparableName(item.name), merchant))) return "brand";
    return null;
}

/**
 * Runs every check over a parsed read and splits it into what can be offered
 * and what a person has to confirm.
 * @param parsed - The fields and the review the parser produced.
 * @param context - Where the read came from and who is reading.
 */
export function checkReceipt(parsed: ParsedReceipt, context: ReceiptContext): ReceiptRead {
    const fields: ReceiptFields = structuredClone(parsed.fields);
    const review: ReceiptReview[] = [...parsed.review];
    const hold = (field: keyof ReceiptFields, reason: ReceiptReview["reason"], detail?: ReceiptReview["detail"]) => {
        const value = fields[field];
        if (value === undefined) return;
        review.push({ field, reason, values: [value], ...(detail ? { detail } : {}) });
        delete fields[field];
    };

    for (const field of ["merchantTaxId", "recipientTaxId"] as const) {
        const value = fields[field];
        if (value === undefined) continue;
        const check = checkTaxId(value);
        if (check.status === "invalid") hold(field, "checksum");
        else fields[field] = check.normalized;
    }

    const role = supplierRole(fields, context);
    if (role) {
        hold("merchant", "role", role);
        // A brand's name says nothing about whose tax id was read; the others
        // put the id in doubt too.
        if (role !== "brand") hold("merchantTaxId", "role", role);
    }

    if (fields.taxes) {
        const agreeing: ReceiptTax[] = [];
        fields.taxes.forEach((row, index) => {
            if (taxRowAgrees(row) === false) review.push({ field: `taxes.${index}`, reason: "tax-mismatch", values: [row] });
            else agreeing.push(row);
        });
        if (agreeing.length > 0) fields.taxes = agreeing;
        else delete fields.taxes;
        const rows = parsed.fields.taxes ?? [];
        if (fields.taxAmount !== undefined && rows.length > 0 && rows.every((row) => row.amount !== undefined)) {
            const sum = rows.reduce((acc, row) => acc + (row.amount ?? 0), 0);
            if (Math.abs(sum - fields.taxAmount) > 0.02 * rows.length + 0.02) hold("taxAmount", "tax-mismatch");
        }
    }

    const sum = sumMismatch(fields);
    if (sum !== null && fields.total !== undefined) {
        review.push({ field: "total", reason: "sum-mismatch", values: [fields.total, sum] });
        delete fields.total;
    }
    // The lines may agree with the subtotal while the total is nowhere near
    // subtotal plus tax: the same relative check, one level up.
    if (fields.total !== undefined && fields.subtotal !== undefined && fields.taxAmount !== undefined) {
        const expected = fields.subtotal + fields.taxAmount;
        const gap = Math.abs(Math.abs(fields.total) - Math.abs(expected));
        if (gap > TOTAL_TOLERANCE && gap / Math.max(Math.abs(fields.total), Math.abs(expected)) > TOTAL_RELATIVE_TOLERANCE) {
            review.push({ field: "total", reason: "sum-mismatch", values: [fields.total, Math.round(expected * 100) / 100] });
            delete fields.total;
        }
    }

    const warnings = [...(context.warnings ?? [])];
    const doubted = review.some((entry) => entry.field === "total" || entry.field === "merchant" || entry.reason === "disagreement");
    // A total standing entirely alone - no supplier, no date - is what a badly
    // lit photo produces: a number lifted out of a page nothing else was read from.
    const uncorroborated = fields.total === undefined || (fields.merchant === undefined && fields.date === undefined);
    const confidence = doubted || uncorroborated || warnings.includes("low-confidence") ? "low" : "high";
    return { fields, review, confidence, source: context.source, warnings };
}

function sameValue(a: unknown, b: unknown): boolean {
    if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 0.005;
    if (typeof a === "string" && typeof b === "string") {
        return comparableName(a) === comparableName(b) || normalizeTaxId(a) === normalizeTaxId(b);
    }
    return JSON.stringify(a) === JSON.stringify(b);
}

function sumOf(rows: readonly { total?: number; amount?: number }[]): number {
    return rows.reduce((acc, row) => acc + (row.total ?? row.amount ?? 0), 0);
}

/**
 * Two reads of the same document, joined. A field both read the same is kept;
 * a field they read differently is held back with both values; a field only
 * one of them read is kept, since the other simply did not see it.
 * @param primary - The read the source is reported as.
 * @param secondary - The second opinion.
 */
export function reconcileReceipts(primary: ParsedReceipt, secondary: ParsedReceipt): ParsedReceipt {
    const fields: ReceiptFields = {};
    const review: ReceiptReview[] = [...primary.review];
    const scalars = Object.keys({ ...primary.fields, ...secondary.fields }).filter((key) => key !== "items" && key !== "taxes") as (keyof ReceiptFields)[];
    for (const key of scalars) {
        const a = primary.fields[key];
        const b = secondary.fields[key];
        if (a !== undefined && b !== undefined && !sameValue(a, b)) {
            review.push({ field: key, reason: "disagreement", values: [a, b] });
            continue;
        }
        const value = a ?? b;
        if (value !== undefined) (fields as Record<string, unknown>)[key] = value;
    }
    for (const key of ["items", "taxes"] as const) {
        const a = primary.fields[key];
        const b = secondary.fields[key];
        if (a && b && Math.abs(sumOf(a) - sumOf(b)) > 0.02) {
            review.push({ field: key, reason: "disagreement", values: [a, b] });
            continue;
        }
        const value = a ?? b;
        if (value) (fields as Record<string, unknown>)[key] = value;
    }
    return { fields, review };
}
