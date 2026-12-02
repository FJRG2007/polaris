/**
 * Turns a model's reply into receipt fields, each validated on its own.
 *
 * Ported from FJRG2007/orphion (`src/lib/receipts/parse.ts`). The reference
 * project returns whatever the model said; here every field is normalized and
 * then validated alone, so one unreadable total does not throw away a correctly
 * read supplier and date - and a value that fails is held back for a person to
 * confirm instead of being passed on as if it had been read.
 */

import type { z } from "zod";
import { extractJsonObject } from "../json.js";
import { parseAmount, parseDate } from "../numbers.js";
import {
    RECEIPT_CURRENCIES,
    RECEIPT_UNITS,
    receiptFieldsSchema,
    receiptLineSchema,
    receiptTaxSchema,
    type ReceiptFields,
    type ReceiptLine,
    type ReceiptReview,
    type ReceiptTax
} from "./schema.js";

/** A model asked for a missing value sometimes answers with the word rather than null. */
const ABSENT = new Set(["", "null", "none", "n/a", "na", "-", "unknown", "desconocido", "no disponible"]);

function toNumber(value: unknown): number | undefined {
    if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
    if (typeof value !== "string") return undefined;
    const raw = value.trim();
    if (ABSENT.has(raw.toLowerCase())) return undefined;
    return parseAmount(raw) ?? undefined;
}

function toText(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    // A multi-line merchant block arrives with line breaks; a field is one line.
    const text = value.replace(/\s+/g, " ").trim();
    return ABSENT.has(text.toLowerCase()) ? undefined : text;
}

function toDate(value: unknown): string | undefined {
    const text = toText(value);
    return text ? parseDate(text) : undefined;
}

const SYMBOLS: Readonly<Record<string, string>> = { "€": "EUR", "£": "GBP", EURO: "EUR", EUROS: "EUR" };

function toCurrency(value: unknown): string | undefined {
    const text = toText(value)?.toUpperCase();
    if (!text) return undefined;
    return SYMBOLS[text] ?? text;
}

function toUnit(value: unknown): string | undefined {
    const text = toText(value)?.toLowerCase().replace(/\.$/, "");
    if (!text) return undefined;
    const aliases: Readonly<Record<string, string>> = { u: "unit", ud: "unit", uds: "unit", un: "unit", units: "unit", kgs: "kg", lt: "l", litro: "l", litros: "l", caja: "pack", pk: "pack" };
    return aliases[text] ?? text;
}

/** The fields read, and the ones that failed their own validation. */
export interface ParsedReceipt {
    fields: ReceiptFields;
    review: ReceiptReview[];
}

function keep<K extends keyof ReceiptFields>(parsed: ParsedReceipt, key: K, value: unknown, raw: unknown): void {
    if (value === undefined) {
        // Something was written but none of it could be read as this field.
        if (raw !== undefined && raw !== null && toText(String(raw)) !== undefined) {
            parsed.review.push({ field: key, reason: "invalid", values: [raw] });
        }
        return;
    }
    const schema = receiptFieldsSchema.shape[key] as z.ZodTypeAny;
    const result = schema.safeParse(value);
    if (result.success && result.data !== undefined) parsed.fields[key] = result.data as ReceiptFields[K];
    else parsed.review.push({ field: key, reason: "invalid", values: [raw] });
}

function first(raw: Record<string, unknown>, ...keys: string[]): unknown {
    for (const key of keys) {
        if (raw[key] !== undefined && raw[key] !== null) return raw[key];
    }
    return undefined;
}

function toItems(value: unknown, parsed: ParsedReceipt): ReceiptLine[] {
    if (!Array.isArray(value)) return [];
    const items: ReceiptLine[] = [];
    for (const entry of value.slice(0, 200)) {
        if (!entry || typeof entry !== "object") continue;
        const raw = entry as Record<string, unknown>;
        const unit = toUnit(first(raw, "unit", "uom"));
        const candidate = {
            // Small models drift between this key and the reference project's.
            name: toText(first(raw, "name", "item_name", "description")),
            quantity: toNumber(first(raw, "quantity", "item_quantity", "qty")),
            unit: unit && (RECEIPT_UNITS as readonly string[]).includes(unit) ? unit : undefined,
            unitPrice: toNumber(first(raw, "unitPrice", "unit_price", "item_price", "price")),
            total: toNumber(first(raw, "total", "item_total", "amount"))
        };
        const result = receiptLineSchema.safeParse(candidate);
        if (result.success) items.push(result.data);
        else if (candidate.name) parsed.review.push({ field: "items", reason: "invalid", values: [entry] });
    }
    return items;
}

function toTaxes(value: unknown, parsed: ParsedReceipt): ReceiptTax[] {
    if (!Array.isArray(value)) return [];
    const taxes: ReceiptTax[] = [];
    for (const entry of value.slice(0, 10)) {
        if (!entry || typeof entry !== "object") continue;
        const raw = entry as Record<string, unknown>;
        const rateText = first(raw, "rate", "vat_rate", "percent");
        const candidate = {
            rate: toNumber(typeof rateText === "string" ? rateText.replace("%", "") : rateText),
            base: toNumber(first(raw, "base", "taxable", "net")),
            amount: toNumber(first(raw, "amount", "tax", "vat"))
        };
        const result = receiptTaxSchema.safeParse(candidate);
        if (result.success) taxes.push(result.data);
        else parsed.review.push({ field: `taxes.${taxes.length}`, reason: "invalid", values: [entry] });
    }
    return taxes;
}

/**
 * Reads a model reply into receipt fields.
 * @param reply - The raw reply.
 * @returns What passed validation, and what was read but failed it. An
 *          unreadable reply yields no fields at all, never an error dressed as data.
 */
export function parseReceiptReply(reply: string): ParsedReceipt {
    const parsed: ParsedReceipt = { fields: {}, review: [] };
    const raw = extractJsonObject(reply);
    if (!raw) return parsed;

    const text = (key: keyof ReceiptFields, ...keys: string[]) => {
        const value = first(raw, key, ...keys);
        keep(parsed, key, toText(value), value);
    };
    const money = (key: keyof ReceiptFields, ...keys: string[]) => {
        const value = first(raw, key, ...keys);
        keep(parsed, key, toNumber(value), value);
    };
    const day = (key: keyof ReceiptFields, ...keys: string[]) => {
        const value = first(raw, key, ...keys);
        keep(parsed, key, toDate(value), value);
    };

    text("merchant", "merchant_name", "vendor", "seller", "supplier");
    text("merchantTaxId", "merchant_tax_id", "vendor_tax_id", "seller_tax_id");
    text("recipient", "customer", "bill_to");
    text("recipientTaxId", "recipient_tax_id", "customer_tax_id");
    day("date", "transaction_date", "issue_date", "invoice_date");
    day("dueDate", "due_date");
    money("total", "total_amount", "grand_total");
    money("subtotal", "sub_total");
    money("taxAmount", "tax_amount", "tax", "vat");
    const currency = first(raw, "currency", "currency_code");
    const code = toCurrency(currency);
    keep(parsed, "currency", code && (RECEIPT_CURRENCIES as readonly string[]).includes(code) ? code : undefined, currency);
    text("documentNumber", "document_number", "invoice_number", "receipt_number");
    text("paymentMethod", "payment_method");

    const taxes = toTaxes(first(raw, "taxes", "vat_breakdown"), parsed);
    if (taxes.length > 0) parsed.fields.taxes = taxes;
    const items = toItems(first(raw, "items", "line_items"), parsed);
    if (items.length > 0) parsed.fields.items = items;
    return parsed;
}
