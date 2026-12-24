/**
 * A unit price as a person reads it: "1,25 €/kg". Stored prices are in
 * thousandths of a cent, so a cheap article keeps its decimals. Client-safe.
 */

/** `milli` thousandths of a cent per base unit, in `currency`, followed by `unit` ("/kg"). */
export function formatUnitPrice(milli: number, currency: string, locale: string, unit: string): string {
    const major = milli / 100_000;
    const digits = Math.abs(major) >= 1 ? 2 : 4;
    const amount = new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: digits }).format(major);
    return `${amount}${unit}`;
}
