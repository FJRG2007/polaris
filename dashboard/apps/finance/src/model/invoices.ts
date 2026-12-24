/**
 * Invoices, the pure part: an issued invoice's total from its lines, the
 * state an invoice is in, whether invoices may be paid together, the next
 * number and payment reference, and which movement settles which open
 * invoice or batch.
 *
 * Matching is the source app's: an invoice's payment reference found in a
 * movement's text is exact and safe to apply on its own; otherwise the amount
 * has to be within 10 % of what is left before the date and the counterparty
 * are weighed in, and only a confident guess is offered, never applied. One
 * movement settles one target, strongest first. Client-safe.
 */

import { foldText } from "./text";
import type { InvoiceDirection, InvoiceItemInput } from "./schemas";
import { amountScore, dateScore, nameTokens, textMatchesTokens } from "./matching";

export type InvoiceState = "paid" | "pending" | "overdue" | "document";

/** VAT on the subtotal, rounded once to the cent, as the source app worked it out on the server. */
export function invoiceTotal(items: readonly InvoiceItemInput[], taxBps: number | null): { subtotalCents: number; taxCents: number; totalCents: number } {
    const subtotal = Math.round(items.reduce((sum, item) => sum + item.quantity * item.unitCents, 0));
    const tax = Math.round((subtotal * (taxBps ?? 0)) / 10_000);
    return { subtotalCents: subtotal, taxCents: tax, totalCents: subtotal + tax };
}

/** Paid once what was paid covers it; overdue past its due day; a document only when nobody owes anybody. */
export function invoiceState(input: { direction: InvoiceDirection | null; amountCents: number; paidCents: number; paidOn: string | null; dueOn: string | null }, today: string): InvoiceState {
    if (input.paidOn !== null || (input.amountCents > 0 && input.paidCents >= input.amountCents)) return "paid";
    if (input.direction === null) return "document";
    return input.dueOn !== null && input.dueOn < today ? "overdue" : "pending";
}

/** Money in collects a receivable; money out pays a payable. */
export function settlingType(direction: InvoiceDirection): "income" | "expense" {
    return direction === "receivable" ? "income" : "expense";
}

export interface GroupableInvoice {
    readonly currency: string;
    readonly direction: InvoiceDirection | null;
    readonly paid: boolean;
    readonly batchId: string | null;
}

/** Why these invoices cannot be paid together, or null when they can. */
export function batchRefusal(invoices: readonly GroupableInvoice[], direction: InvoiceDirection, batchId: string | null = null): "paid" | "otherBatch" | "direction" | "currency" | null {
    for (const invoice of invoices) {
        if (invoice.paid) return "paid";
        if (invoice.batchId !== null && invoice.batchId !== batchId) return "otherBatch";
        if (invoice.direction !== null && invoice.direction !== direction) return "direction";
    }
    return new Set(invoices.map((invoice) => invoice.currency)).size > 1 ? "currency" : null;
}

/** The next number in the year's series: INV-2026-0001 after none, -0013 after -0012. */
export function nextInvoiceNumber(year: number, taken: readonly string[]): string {
    const prefix = `INV-${year}-`;
    const highest = taken.reduce((best, number) => {
        if (!number.startsWith(prefix)) return best;
        const value = Number(number.slice(prefix.length));
        return Number.isInteger(value) && value > best ? value : best;
    }, 0);
    return `${prefix}${String(highest + 1).padStart(4, "0")}`;
}

/** A fresh reference to ask for in the transfer's concept: RCV-583951 to collect, PAY-583951 to pay. */
export function paymentReference(direction: InvoiceDirection, random: () => number = Math.random): string {
    return `${direction === "receivable" ? "RCV" : "PAY"}-${Math.floor(100_000 + random() * 900_000)}`;
}

/** Shortest reference matched inside a line: anything shorter turns up by chance. */
const MIN_REFERENCE = 4;
const squeeze = (text: string) => foldText(text).replace(/[^a-z0-9]/g, "");

/** Whether the reference appears in the movement's text, ignoring case, spaces and punctuation. */
export function referenceHit(reference: string, text: string): boolean {
    const needle = squeeze(reference);
    return needle.length >= MIN_REFERENCE && squeeze(text).includes(needle);
}

export interface SettlementTarget {
    readonly kind: "invoice" | "batch";
    readonly id: string;
    readonly title: string;
    readonly direction: InvoiceDirection;
    readonly currency: string;
    readonly outstandingCents: number;
    readonly reference: string;
    readonly contactId: string | null;
    /** Every name it could be paid under: the contact, its aliases, sender and recipient. */
    readonly names: readonly string[];
    readonly dueOn: string | null;
}

export interface SettlementMovement {
    readonly id: string;
    readonly type: "income" | "expense" | "transfer";
    readonly amountCents: number;
    readonly currency: string;
    readonly date: string;
    readonly text: string;
    readonly contactId: string | null;
}

export interface SettlementMatch {
    readonly kind: "invoice" | "batch";
    readonly targetId: string;
    readonly movementId: string;
    /** 0 to 100. */
    readonly confidence: number;
    readonly exact: boolean;
    readonly reasons: readonly ("reference" | "amount" | "date" | "counterparty")[];
}

const WEIGHTS = { amount: 0.5, date: 0.2, counterparty: 0.3 } as const;
const AMOUNT_GATE = 0.9;
const DATE_WINDOW_DAYS = 20;
const THRESHOLD = 0.6;

/** How well a movement settles a target, or null when it cannot (another currency or way, too far off in amount). */
export function scoreSettlement(target: SettlementTarget, movement: SettlementMovement): Omit<SettlementMatch, "kind" | "targetId" | "movementId"> | null {
    if (movement.currency !== target.currency || movement.type !== settlingType(target.direction)) return null;
    if (target.reference && referenceHit(target.reference, movement.text)) return { confidence: 100, exact: true, reasons: ["reference"] };
    const amount = amountScore(movement.amountCents, target.outstandingCents);
    if (amount < AMOUNT_GATE) return null;
    const date = dateScore(movement.date, target.dueOn, DATE_WINDOW_DAYS);
    const tokens = target.names.flatMap((name) => nameTokens(name));
    const counterparty = target.contactId !== null && movement.contactId === target.contactId ? 1 : tokens.length > 0 && textMatchesTokens(movement.text, tokens) ? 1 : 0;
    const confidence = Math.min(1, amount * WEIGHTS.amount + date * WEIGHTS.date + counterparty * WEIGHTS.counterparty);
    if (confidence < THRESHOLD) return null;
    const reasons = (
        [
            ["amount", amount],
            ["date", date],
            ["counterparty", counterparty]
        ] as const
    )
        .filter(([, score]) => score >= 0.4)
        .map(([reason]) => reason);
    return { confidence: Math.round(confidence * 100), exact: false, reasons };
}

/** The strongest match for each movement and each target, never one movement for two targets. */
export function suggestSettlements(targets: readonly SettlementTarget[], movements: readonly SettlementMovement[]): SettlementMatch[] {
    const scored: SettlementMatch[] = [];
    for (const target of targets) {
        for (const movement of movements) {
            const result = scoreSettlement(target, movement);
            if (result) scored.push({ kind: target.kind, targetId: target.id, movementId: movement.id, ...result });
        }
    }
    scored.sort((a, b) => b.confidence - a.confidence || Number(b.exact) - Number(a.exact));
    const usedMovements = new Set<string>();
    const usedTargets = new Set<string>();
    return scored.filter((match) => {
        if (usedMovements.has(match.movementId) || usedTargets.has(match.targetId)) return false;
        usedMovements.add(match.movementId);
        usedTargets.add(match.targetId);
        return true;
    });
}

/** What a stored invoice document may be, and how large. */
export const INVOICE_FILE_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp"] as const;
export const MAX_INVOICE_FILE_BYTES = 15 * 1024 * 1024;

/** The file's type from its first bytes, never from what the browser said. */
export function sniffInvoiceFile(bytes: Uint8Array): (typeof INVOICE_FILE_TYPES)[number] | null {
    const starts = (...values: number[]) => values.every((value, index) => bytes[index] === value);
    if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return "application/pdf";
    if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
    if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
    if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
    return null;
}

// What the screen reads ------------------------------------------------------

export interface InvoiceStepView {
    readonly id: string;
    readonly label: string;
    readonly status: "pending" | "in_progress" | "done";
    readonly happenedOn: string | null;
    readonly note: string;
    readonly movementId: string | null;
    readonly movementConcept: string;
}

export interface InvoiceView {
    readonly id: string;
    readonly source: "issued" | "received";
    readonly number: string;
    readonly alias: string;
    readonly senderName: string;
    readonly senderTaxId: string;
    readonly recipientName: string;
    readonly recipientTaxId: string;
    readonly amountCents: number;
    readonly paidCents: number;
    readonly currency: string;
    readonly direction: InvoiceDirection | null;
    readonly state: InvoiceState;
    readonly contactId: string | null;
    readonly contactName: string;
    readonly paymentRef: string;
    readonly issuedOn: string;
    readonly dueOn: string | null;
    readonly paidOn: string | null;
    readonly settledMovementId: string | null;
    readonly settledMovementConcept: string;
    readonly batchId: string | null;
    readonly folderId: string | null;
    readonly pendingId: string | null;
    readonly taxBps: number | null;
    readonly items: readonly InvoiceItemInput[];
    readonly notes: string;
    readonly file: { readonly name: string; readonly size: number | null; readonly mime: string } | null;
    readonly steps: readonly InvoiceStepView[];
}

export interface InvoiceFolderView {
    readonly id: string;
    readonly name: string;
    readonly parentId: string | null;
    readonly count: number;
}

export interface InvoiceBatchView {
    readonly id: string;
    readonly direction: InvoiceDirection;
    readonly reference: string;
    readonly note: string;
    readonly status: "open" | "settled" | "canceled";
    readonly contactId: string | null;
    readonly contactName: string;
    readonly currency: string;
    readonly totalCents: number;
    readonly outstandingCents: number;
    readonly settledOn: string | null;
    readonly settledMovementConcept: string;
    readonly invoiceIds: readonly string[];
}

export interface InvoiceSuggestionView extends SettlementMatch {
    readonly targetTitle: string;
    readonly outstandingCents: number;
    readonly currency: string;
    readonly movementConcept: string;
    readonly movementDate: string;
    readonly movementCents: number;
}

export interface OwedTotal {
    readonly currency: string;
    readonly receivableCents: number;
    readonly receivableCount: number;
    readonly payableCents: number;
    readonly payableCount: number;
}

export interface InvoicesView {
    readonly invoices: readonly InvoiceView[];
    readonly folders: readonly InvoiceFolderView[];
    readonly batches: readonly InvoiceBatchView[];
    readonly suggestions: readonly InvoiceSuggestionView[];
    readonly owed: readonly OwedTotal[];
    readonly pending: readonly { readonly id: string; readonly concept: string }[];
    /** More invoices match than one page holds. */
    readonly truncated: boolean;
}
