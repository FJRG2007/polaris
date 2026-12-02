/**
 * The thin edge between Finance and Polaris's one document reader (the core
 * reader: a PDF's text layer, what the device read, then Polar's vision
 * model). Finance never reads a picture itself. This module only turns the
 * reader's answer into Finance's terms: integer cents in the document's
 * currency, units Finance prices by, and the fields held back for a person to
 * confirm kept apart from the ones safe to prefill.
 *
 * `ReaderReceipt` is the subset of the reader's `ReceiptRead` Finance relies
 * on, written out structurally so this file builds before the reader lands;
 * when it does, the server side passes its answer straight in. Pure and
 * client-safe.
 */

export const DOCUMENT_UNITS = ["unit", "kg", "g", "l", "ml", "pack"] as const;
export type DocumentUnit = (typeof DOCUMENT_UNITS)[number];

/** The reader's receipt answer, as far as Finance reads it. Amounts are decimal numbers. */
export interface ReaderReceipt {
    readonly fields: {
        readonly merchant?: string;
        readonly merchantTaxId?: string;
        readonly recipient?: string;
        readonly recipientTaxId?: string;
        readonly date?: string;
        readonly dueDate?: string;
        readonly total?: number;
        readonly subtotal?: number;
        readonly taxAmount?: number;
        readonly currency?: string;
        readonly documentNumber?: string;
        readonly taxes?: readonly { rate: number; base?: number; amount?: number }[];
        readonly items?: readonly { name: string; quantity?: number; unit?: string; unitPrice?: number; total?: number }[];
    };
    readonly review: readonly { field: string; reason: string; values: readonly unknown[] }[];
    readonly confidence: "high" | "low";
}

export interface DocumentLine {
    readonly name: string;
    readonly quantity: number | null;
    readonly unit: DocumentUnit | null;
    readonly unitPriceCents: number | null;
    readonly totalCents: number | null;
}

/** A purchase document in Finance's terms: what may be prefilled, and what waits for a person. */
export interface FinanceDocument {
    readonly supplierName: string | null;
    readonly supplierTaxId: string | null;
    readonly date: string | null;
    readonly dueDate: string | null;
    readonly number: string | null;
    readonly currency: string | null;
    readonly totalCents: number | null;
    readonly subtotalCents: number | null;
    readonly taxCents: number | null;
    readonly taxes: readonly { ratePercent: number; baseCents: number | null; taxCents: number | null }[];
    readonly lines: readonly DocumentLine[];
    /** Field names the reader held back; a screen asks before using any of them. */
    readonly toConfirm: readonly string[];
    readonly confident: boolean;
}

/** A decimal amount as cents, or null when it is not a finite number. */
export function toCents(value: number | undefined): number | null {
    return typeof value === "number" && Number.isFinite(value) ? Math.round(value * 100) : null;
}

export function fromReaderReceipt(read: ReaderReceipt): FinanceDocument {
    const fields = read.fields;
    return {
        supplierName: fields.merchant?.trim() || null,
        supplierTaxId: fields.merchantTaxId?.trim() || null,
        date: fields.date ?? null,
        dueDate: fields.dueDate ?? null,
        number: fields.documentNumber ?? null,
        currency: fields.currency && /^[A-Z]{3}$/.test(fields.currency) ? fields.currency : null,
        totalCents: toCents(fields.total),
        subtotalCents: toCents(fields.subtotal),
        taxCents: toCents(fields.taxAmount),
        taxes: (fields.taxes ?? []).map((tax) => ({ ratePercent: tax.rate, baseCents: toCents(tax.base), taxCents: toCents(tax.amount) })),
        lines: (fields.items ?? []).map((item) => ({
            name: item.name.trim(),
            quantity: typeof item.quantity === "number" && item.quantity > 0 ? item.quantity : null,
            unit: (DOCUMENT_UNITS as readonly string[]).includes(item.unit ?? "") ? (item.unit as DocumentUnit) : null,
            unitPriceCents: toCents(item.unitPrice),
            totalCents: toCents(item.total)
        })),
        toConfirm: [...new Set(read.review.map((entry) => entry.field))],
        confident: read.confidence === "high"
    };
}
