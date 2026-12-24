/**
 * Money, rates and plain numbers written the way the reader's Polaris display
 * preferences say (their region's separators, their clock and date order),
 * while an amount keeps its own currency: a venue in yen shows no decimals and
 * one in euros shows two, whatever the reader's preferred currency is.
 *
 * Amounts are integers in hundredths of the currency's unit, as stored.
 *
 * Pure: it takes the host's `DisplayFormat` (or anything with its `number`).
 */

import { numberLocaleFor } from "@polaris/core";

export interface NumberFormatter {
    number(value: number | null | undefined, options?: Intl.NumberFormatOptions): string;
}

/** 1250 -> "12,50 EUR" / "EUR 12.50", in the currency's own minor units. */
export function formatMoney(format: NumberFormatter, cents: number, currency: string): string {
    return format.number(cents / 100, { style: "currency", currency });
}

/** A rate in basis points: 1000 -> "10 %" / "10%"; 550 -> "5,5 %". */
export function formatRate(format: NumberFormatter, basisPoints: number): string {
    return format.number(basisPoints / 10_000, { style: "percent", maximumFractionDigits: 2 });
}

/** An amount as a person types it back into a field: 1250 -> "12,50" or "12.50", no grouping. */
export function typedAmount(format: NumberFormatter, cents: number): string {
    return format.number(cents / 100, { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });
}

/**
 * The locale a venue's papers write amounts, rates and dates with: the words in
 * `language`, the separators and symbol placement of the venue's country - a
 * receipt in Madrid reads "12,50 €" even when the till is in English. A country
 * may carry a subdivision ("ES-CN"); the country decides. No country yet follows
 * the language.
 */
export function venueLocale(language: string, country: string | null | undefined): string {
    return numberLocaleFor(language, country ? country.slice(0, 2).toUpperCase() : null);
}
