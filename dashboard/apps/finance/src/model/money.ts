/**
 * Money as Finance keeps it: an integer number of cents and the ISO 4217 code
 * beside it, never a float. Typed amounts and statement cells are parsed here
 * from how people and banks write them ("12,50", "1.234,56", "-1,234.56",
 * "12,50 EUR"); shown amounts are formatted in the reader's own number style.
 * Client-safe.
 */

export const CURRENCIES = ["EUR", "USD", "GBP", "CHF", "MXN", "JPY", "SEK", "NOK", "DKK", "PLN", "CZK", "CAD", "AUD"] as const;
export type CurrencyCode = (typeof CURRENCIES)[number];

const CURRENCY = /^[A-Z]{3}$/;

export function isCurrency(value: string): boolean {
    return CURRENCY.test(value);
}

/** The largest amount Finance stores: well inside a safe integer, far above any real movement. */
export const MAX_CENTS = 100_000_000_000_00;

/**
 * Cents from a typed or exported amount, or null when it is not one.
 *
 * The last "," or "." followed by one or two digits is the decimal mark; every
 * other "," "." space or apostrophe is a thousands separator. A trailing or
 * leading currency code or symbol is dropped, and a minus or parentheses make
 * it negative.
 */
export function parseCents(raw: string): number | null {
    let text = raw.trim().replace(/ /g, " ");
    if (!text) return null;
    let negative = false;
    if (/^\(.*\)$/.test(text)) {
        negative = true;
        text = text.slice(1, -1);
    }
    // A currency code or symbol before or after the number ("EUR 12", "12,50€"), nothing else.
    text = text.replace(/^(?:[a-z]{3}|[€$£¥])\s*|\s*(?:[a-z]{3}|[€$£¥])$/gi, "").trim();
    if (text.startsWith("-") || text.startsWith("−")) {
        negative = !negative;
        text = text.slice(1);
    } else if (text.endsWith("-")) {
        negative = !negative;
        text = text.slice(0, -1);
    } else if (text.startsWith("+")) {
        text = text.slice(1);
    }
    text = text.trim();
    if (!/^[\d.,' ]+$/.test(text) || !/\d/.test(text)) return null;
    const decimal = /[.,](\d{1,2})$/.exec(text);
    const whole = (decimal ? text.slice(0, decimal.index) : text).replace(/[.,' ]/g, "");
    if (!/^\d*$/.test(whole)) return null;
    const fraction = decimal ? decimal[1]!.padEnd(2, "0") : "00";
    const value = Number(whole || "0") * 100 + Number(fraction);
    if (!Number.isSafeInteger(value) || value > MAX_CENTS) return null;
    return negative ? -value : value;
}

/** An amount in its own currency, in the reader's language ("1.234,56 EUR" style per locale). */
export function formatCents(amountCents: number, currency: string, locale: string): string {
    try {
        return new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: "symbol" }).format(amountCents / 100);
    } catch {
        return `${(amountCents / 100).toFixed(2)} ${currency}`;
    }
}

/** Sum of amounts that share one currency; amounts in different currencies are never added together. */
export function sumByCurrency(rows: readonly { amountCents: number; currency: string }[]): Record<string, number> {
    const totals: Record<string, number> = {};
    for (const row of rows) totals[row.currency] = (totals[row.currency] ?? 0) + row.amountCents;
    return totals;
}
