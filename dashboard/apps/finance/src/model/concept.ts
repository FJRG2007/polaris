/**
 * Concept text rules: the stable grouping key of a statement line, its identity
 * for "the same thing, next month", and the looser test of whether a real charge
 * is the movement that was expected. Ported from the source app's
 * `lib/recurring/concept.ts`. Pure and client-safe.
 */

import { foldText } from "./text";

// Accent-free lowercase text with digits and punctuation reduced to spaces.
function flatten(text: string): string {
    return foldText(text)
        .replace(/\d+/g, " ")
        .replace(/[^\w\s]/g, " ");
}

// Period words that make an otherwise identical concept differ every cycle, so a payroll line reads as
// a new movement each month ("NOMINA JULIO 2026 ..." vs "NOMINA JUNIO 2026 ..."). Spanish and English
// month names (full and the abbreviations statements use) plus the cycle nouns around them.
const PERIOD_WORDS = /\b(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre|ene|feb|mar|abr|may|jun|jul|ago|sep|sept|oct|nov|dic|january|february|march|april|june|july|august|september|october|november|december|jan|apr|aug|dec|mes|mensual|monthly|trimestre|semestre|anual)\b/g;

// Payroll vocabulary: what a salary line calls itself, in either language. A user-defined "ByteHide
// Salary" and a bank-issued "NOMINA JULIO 2026" are the same movement even though they share no
// wording, so both sides being payroll is itself evidence of a match.
const PAYROLL_WORDS = /\b(nomina|nominas|payroll|salary|salaries|salario|salarial|sueldo|paycheck|payslip|wage|wages)\b/;

// Generic transfer vocabulary that says nothing about WHO or WHAT: shared by unrelated movements, so it
// must never be the token two concepts are matched on.
const GENERIC_WORDS = new Set([
    "payment", "payments", "transfer", "transferencia", "transferencias", "pago", "pagos", "abono",
    "ingreso", "ingresos", "bizum", "sepa", "cuenta", "account", "credit", "charge", "cargo", "recibo",
    "from", "para", "desde", "received", "recibido", "trans", "currency", "immediate", "money", "added",
]);

// Normalizes a transaction concept to a stable grouping key for recurring-pattern detection: lowercase,
// drop digits, punctuation and period words, keep the first three words. Two charges share a pattern
// when their keys match (e.g. "NETFLIX 1/3" and "Netflix.com" both key to "netflix", and every
// "NOMINA <month> <year> Payment from X" keys to "nomina payment from").
export function normalizeConcept(concept: string): string {
    return flatten(concept)
        .replace(PERIOD_WORDS, " ")
        .trim()
        .split(/\s+/)
        .slice(0, 3)
        .join(" ");
}

// Identity of a concept for "the same thing, next month" purposes: the full wording minus digits,
// punctuation and period words. Unlike normalizeConcept it keeps every word, so it stays specific
// enough to tell two Bizums apart ("cine mio ana bizum payment to francisco q") while still collapsing
// the cycle out of a payroll line ("NOMINA JULIO 2026 Payment from X" and its August twin key alike).
// Used to remember a category for a merchant no merchant rule recognizes.
export function conceptIdentityKey(concept: string): string {
    return flatten(concept).replace(PERIOD_WORDS, " ").trim().split(/\s+/).join(" ");
}

// True when the text names a payroll movement in either language.
export function isPayrollConcept(concept: string): boolean {
    return PAYROLL_WORDS.test(flatten(concept));
}

// Words that actually identify the counterparty or the thing being paid: long enough to be meaningful,
// and stripped of period, payroll and generic-transfer vocabulary. "ByteHide Salary (28000 NET)" and
// "NOMINA JULIO 2026 Payment from Bytehide Solutions, S.l." both keep "bytehide".
export function distinctiveTokens(concept: string): Set<string> {
    const words = flatten(concept).replace(PERIOD_WORDS, " ").split(/\s+/);
    return new Set(words.filter((w) => w.length >= 4 && !GENERIC_WORDS.has(w) && !PAYROLL_WORDS.test(w)));
}

// Whether a real transaction concept describes the same movement as an expected one. Three ways to
// agree, in order of strength: the same grouping key, a shared distinctive word (the counterparty), or
// both sides being payroll - which is what links a user-named "ByteHide Salary" to the bank's
// "NOMINA JULIO 2026 ..." line. Callers still gate on amount and date; this only judges the text.
export function conceptsDescribeSameMovement(expected: string, actual: string): boolean {
    const expectedKey = normalizeConcept(expected);
    if (expectedKey && expectedKey === normalizeConcept(actual)) return true;

    const actualTokens = distinctiveTokens(actual);
    for (const token of distinctiveTokens(expected)) {
        if (actualTokens.has(token)) return true;
    }

    return isPayrollConcept(expected) && isPayrollConcept(actual);
}
