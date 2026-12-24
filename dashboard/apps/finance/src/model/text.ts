/**
 * One accent and case folding for every text matcher in Finance (rules,
 * contacts, subscriptions, invoices). Bank statements write the same word both
 * ways - "NOMINA" and "Nómina", "comision" and "comisión" - so a rule written
 * with the accent would silently stop matching. Folding the input here means
 * rules are stored accent-free and still match either form. Client-safe.
 */

export function foldText(text: string | null | undefined): string {
    return (text ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}
