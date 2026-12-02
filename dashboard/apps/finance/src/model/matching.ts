/**
 * Text, amount and date similarity shared by every matcher in Finance (rules,
 * contacts, subscriptions, invoices), so they all decide "is this the same
 * merchant" the same way. Ported from the source app's `lib/matching/score.ts` and the
 * name tokens of `lib/subscriptions/matching.ts`. Pure and client-safe.
 */

import { foldText } from "./text";

/**
 * Words a bank statement puts on charges that say nothing about the merchant:
 * payment channel and instrument, movement type, period, and generic product
 * nouns. A name made only of these would otherwise claim every charge that
 * carries the word ("Renfe Virtual Internet" is a train ticket, not the fibre
 * bill), so a name left with no distinctive token stops auto-matching.
 */
export const GENERIC_TOKENS: ReadonlySet<string> = new Set([
    // Channel and instrument.
    "internet", "online", "virtual", "contactless", "movil", "mobile", "telefono", "phone", "web", "app",
    "tarjeta", "card", "visa", "mastercard", "credito", "debito", "efectivo", "cajero", "wallet",
    // Movement type.
    "compra", "compras", "pago", "pagos", "cobro", "cobros", "recibo", "recibos", "cargo", "abono",
    "transferencia", "transfer", "bizum", "domiciliacion", "adeudo", "factura", "cuota", "cuotas",
    "suscripcion", "subscription", "payment", "purchase", "order", "billing", "invoice", "fee",
    // Period and tier.
    "mensual", "anual", "monthly", "yearly", "annual", "plan", "premium", "basic", "basico",
    // Generic entities.
    "comercio", "operacion", "servicio", "servicios", "cliente", "espana", "spain"
]);

/** Stopwords stripped before token matching (ES + EN), plus generic financing and billing terms. */
const STOPWORDS: ReadonlySet<string> = new Set([
    "the", "and", "for", "with", "plan", "pago", "pagos", "plazos", "plazo", "cuota", "cuotas",
    "financiacion", "compra", "deuda", "factura", "facturas", "pedido", "para", "por", "con",
    "de", "del", "la", "el", "los", "las", "un", "una", "y", "transferencia", "transfer", "abono"
]);

const splitWords = (text: string) => foldText(text).replace(/[^a-z0-9]/g, " ").split(/\s+/).filter(Boolean);

/** A token names a merchant on its own: a 4+ letter word, or a 3+ character code with a digit ("1gb"). */
export function isDistinctive(token: string): boolean {
    if (GENERIC_TOKENS.has(token) || /^\d+$/.test(token)) return false;
    return /\d/.test(token) ? token.length >= 3 : token.length >= 4;
}

/**
 * The distinctive tokens of a name, to match statement lines against it. Falls
 * back to 3-letter words for short brands ("HBO"); empty when nothing in the
 * name is distinctive, which turns auto-matching off for it.
 */
export function nameTokens(name: string, extra?: string | null): string[] {
    const words = splitWords(`${name} ${extra ?? ""}`);
    const tokens = words.filter(isDistinctive);
    if (tokens.length > 0) return [...new Set(tokens)];
    return [...new Set(words.filter((token) => token.length >= 3 && !GENERIC_TOKENS.has(token) && !/^\d+$/.test(token)))];
}

/** Whether any token starts a word in the text ("netflix" matches "NETFLIX.COM", "hbo" not "SHBOX"). */
export function textMatchesTokens(text: string, tokens: readonly string[]): boolean {
    if (tokens.length === 0) return false;
    const folded = foldText(text);
    // Tokens are [a-z0-9] only, so they need no escaping.
    return tokens.some((token) => new RegExp(`(^|[^a-z0-9])${token}`).test(folded));
}

/** Meaningful tokens for similarity; model and reference numbers ("rtx4070") are kept, bare numbers dropped. */
export function tokenize(text: string): string[] {
    return foldText(text)
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((token) => token.length >= 2 && !STOPWORDS.has(token) && !/^\d+$/.test(token));
}

/** Shared tokens over the union: one shared brand word does not make two different names equal. */
export function jaccardScore(a: readonly string[], b: readonly string[]): number {
    const left = new Set(a);
    const right = new Set(b);
    if (left.size === 0 || right.size === 0) return 0;
    let shared = 0;
    for (const token of left) if (right.has(token)) shared++;
    return shared / (left.size + right.size - shared);
}

/** Closeness of two positive amounts in [0, 1]: 1 when equal, falling with the relative difference. */
export function amountScore(a: number, b: number): number {
    if (a <= 0 || b <= 0) return 0;
    return Math.max(0, 1 - Math.abs(a - b) / Math.max(a, b));
}

/** Closeness of two "YYYY-MM-DD" days in [0, 1] over a window of days; a missing side scores 0. */
export function dateScore(a: string | null, b: string | null, windowDays: number): number {
    if (!a || !b) return 0;
    const days = Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;
    if (!Number.isFinite(days)) return 0;
    return Math.max(0, 1 - days / windowDays);
}
