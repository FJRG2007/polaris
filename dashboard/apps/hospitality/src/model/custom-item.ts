/**
 * "Varios": something that is not on the menu, rung up with a name and a price
 * typed at the till. It is an order line of its own with no product, taxed at
 * one of the venue's rates, so totals, tax and reports count it like any line.
 * Every venue has it, with nothing to set up. Pure.
 */

import { presetFor, readRates, TAX_CLASSES, type TaxClass } from "./tax-presets";

/** Where it is made: handed over as it is, or sent to the kitchen or the bar. */
export const CUSTOM_ROUTES = ["direct", "kitchen", "bar"] as const;
export type CustomRoute = (typeof CUSTOM_ROUTES)[number];

export const CUSTOM_NAME_MAX = 80;

export interface CustomItem {
    readonly name: string;
    /** Null only where the venue has no rates at all. */
    readonly taxClass: TaxClass | null;
    readonly route: CustomRoute;
}

interface TaxedVenue {
    readonly taxRates?: unknown;
    readonly country?: string | null;
}

/** The rates it can be charged at: the venue's own, else its country's. */
export function customRates(venue: TaxedVenue): Array<{ taxClass: TaxClass; rateBp: number }> {
    const rates: Partial<Record<TaxClass, number>> = readRates(venue.taxRates) ?? presetFor(venue.country ?? "").rates;
    return TAX_CLASSES.flatMap((taxClass) => {
        const rateBp = rates[taxClass];
        return rateBp === undefined ? [] : [{ taxClass, rateBp }];
    });
}

/** The class picked first: a restaurant mostly sells at the reduced rate. */
export function defaultCustomClass(venue: TaxedVenue): TaxClass | null {
    const rates = customRates(venue);
    return (rates.find((r) => r.taxClass === "reduced") ?? rates[0])?.taxClass ?? null;
}

/** The rate of a chosen class in basis points; null when the venue does not have it (never guessed). */
export function customRateBp(venue: TaxedVenue, taxClass: TaxClass | null): number | null {
    const rates = customRates(venue);
    if (rates.length === 0) return taxClass === null ? 0 : null;
    return rates.find((r) => r.taxClass === taxClass)?.rateBp ?? null;
}
