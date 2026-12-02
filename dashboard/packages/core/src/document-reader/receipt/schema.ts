/**
 * The shape a receipt or an invoice is read into.
 *
 * Ported from FJRG2007/orphion (`src/lib/receipts/schema.ts`), itself shaped
 * after bhimrazy/receipt-ocr, and widened for what a business files: both
 * parties' tax ids, and the tax broken down per rate. Every field is optional
 * because a real photo is often partly unreadable, and a field that could not be
 * read has to come back missing rather than invented. Nothing here is written
 * anywhere on its own: it is a suggestion a person confirms.
 */

import { z } from "zod";
import type { ReadSource, ReadWarning } from "../types.js";

/** Upper bound on one document's amount: a guard against "12,50" read as 1250000. */
const MAX_AMOUNT = 10_000_000;
const amount = z.number().finite().min(-MAX_AMOUNT).max(MAX_AMOUNT);

/** The currencies a document is read in; anything else comes back missing. */
export const RECEIPT_CURRENCIES = [
    "EUR", "USD", "GBP", "CHF", "SEK", "NOK", "DKK", "PLN", "CZK", "HUF", "RON", "BGN",
    "MXN", "ARS", "CLP", "COP", "PEN", "BRL", "UYU", "CAD", "AUD", "JPY", "CNY", "MAD"
] as const;
export type ReceiptCurrency = (typeof RECEIPT_CURRENCIES)[number];

/** What a quantity counts, so a price can later be compared per kilo, litre or unit. */
export const RECEIPT_UNITS = ["unit", "kg", "g", "l", "ml", "pack"] as const;

export const receiptLineSchema = z.object({
    name: z.string().trim().min(1).max(120),
    quantity: z.number().finite().positive().max(100_000).optional(),
    unit: z.enum(RECEIPT_UNITS).optional(),
    unitPrice: z.number().finite().min(-1_000_000).max(1_000_000).optional(),
    total: z.number().finite().min(-1_000_000).max(1_000_000).optional()
});
export type ReceiptLine = z.infer<typeof receiptLineSchema>;

/** One VAT rate's row: the base it applies to, the rate in percent, the tax. */
export const receiptTaxSchema = z.object({
    rate: z.number().finite().min(0).max(100),
    base: amount.optional(),
    amount: amount.optional()
});
export type ReceiptTax = z.infer<typeof receiptTaxSchema>;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const name = z.string().trim().min(1).max(160);
const taxId = z.string().trim().min(5).max(20);

export const receiptFieldsSchema = z.object({
    /** Who issued the document and is owed the money: the shop, the supplier. */
    merchant: name.optional(),
    merchantTaxId: taxId.optional(),
    /** Who the document was issued to, when it is printed (invoices usually, tickets rarely). */
    recipient: name.optional(),
    recipientTaxId: taxId.optional(),
    date: isoDate.optional(),
    dueDate: isoDate.optional(),
    /** What was actually charged, taxes included. A refund or credit note is negative. */
    total: amount.optional(),
    subtotal: amount.optional(),
    taxAmount: amount.optional(),
    currency: z.enum(RECEIPT_CURRENCIES).optional(),
    documentNumber: z.string().trim().min(1).max(60).optional(),
    /** As printed: "VISA ****1234", "EFECTIVO". Shown, never matched. */
    paymentMethod: z.string().trim().min(1).max(60).optional(),
    taxes: z.array(receiptTaxSchema).max(10).optional(),
    items: z.array(receiptLineSchema).max(200).optional()
});
export type ReceiptFields = z.infer<typeof receiptFieldsSchema>;
export type ReceiptField = keyof ReceiptFields;

/**
 * Why a field came back for a person to confirm instead of being offered:
 *
 * - `invalid`: the value failed its own validation (an impossible date, a
 *   currency nobody stores, an amount out of range).
 * - `checksum`: a tax id whose check digit does not match: a misread digit.
 * - `sum-mismatch`: the total bears no relation to the line items.
 * - `tax-mismatch`: a rate's base times the rate is not its tax.
 * - `disagreement`: two reads of the same document gave different values.
 * - `role`: the supplier read looks like the wrong party - the recipient
 *   itself, the till software's vendor, the payment processor, a product brand.
 */
export const REVIEW_REASONS = ["invalid", "checksum", "sum-mismatch", "tax-mismatch", "disagreement", "role"] as const;
export type ReviewReason = (typeof REVIEW_REASONS)[number];

export interface ReceiptReview {
    /** The field, or `taxes.N` / `items` for a part of one. */
    field: string;
    reason: ReviewReason;
    /** What was read, every candidate when two reads disagree. Never applied. */
    values: unknown[];
    /** For `role`: which wrong party it looks like. */
    detail?: "recipient" | "software-vendor" | "payment-processor" | "brand";
}

/** A read receipt: what can be offered, and what a person has to confirm first. */
export interface ReceiptRead {
    /** Only values that passed every check. Safe to offer as a prefill. */
    fields: ReceiptFields;
    /** Values held back for a person to confirm. Never written on their own. */
    review: ReceiptReview[];
    /** "low" when the read as a whole should be checked before it is used. */
    confidence: "high" | "low";
    source: ReadSource;
    warnings: ReadWarning[];
}

/**
 * The JSON shape handed to the model, as an example rather than JSON Schema: a
 * small vision model follows a concrete example more reliably, and not every
 * provider accepts a schema-constrained response.
 */
export const RECEIPT_JSON_SHAPE = `{
  "merchant": string | null,
  "merchantTaxId": string | null,
  "recipient": string | null,
  "recipientTaxId": string | null,
  "date": "YYYY-MM-DD" | null,
  "dueDate": "YYYY-MM-DD" | null,
  "total": number | null,
  "subtotal": number | null,
  "taxAmount": number | null,
  "currency": ${RECEIPT_CURRENCIES.map((code) => `"${code}"`).join(" | ")} | null,
  "documentNumber": string | null,
  "paymentMethod": string | null,
  "taxes": [{ "rate": number, "base": number | null, "amount": number | null }],
  "items": [{ "name": string, "quantity": number | null, "unit": ${RECEIPT_UNITS.map((unit) => `"${unit}"`).join(" | ")} | null, "unitPrice": number | null, "total": number | null }]
}`;
