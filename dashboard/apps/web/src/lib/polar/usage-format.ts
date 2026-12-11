/**
 * How Polar's spend reads on screen: token counts in the reader's own digits,
 * and an estimated cost in US dollars - the currency the catalog's prices are
 * published in - with enough places that a fraction of a cent is not shown as
 * nothing.
 *
 * Client-safe.
 */

/** `locale` writes the compact form ("1.2M", "120 mil"), which has words in it;
 *  `numberLocale` (`DisplayFormat.numberLocale`) writes a count in full, the
 *  way the reader's region groups digits. */
export function formatTokens(count: number, locale: string, numberLocale: string = locale): string {
    const compact = count >= 100_000;
    return new Intl.NumberFormat(compact ? locale : numberLocale, {
        notation: compact ? "compact" : "standard"
    }).format(count);
}

/** `locale` is the number locale (`DisplayFormat.numberLocale`). */
export function formatUsd(amount: number, locale: string): string {
    const places = amount === 0 || amount >= 1 ? 2 : amount >= 0.01 ? 3 : 4;
    return new Intl.NumberFormat(locale, {
        style: "currency",
        currency: "USD",
        minimumFractionDigits: places,
        maximumFractionDigits: places
    }).format(amount);
}
