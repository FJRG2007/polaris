/**
 * Which provider a catalog model is used through online: the cheapest one the
 * person holds a key for, else the cheapest one to add a key for (a free one
 * first). Rows Polar cannot call are never offered.
 *
 * Pure and client-safe; the read is `online.ts`.
 */

import type { PickTarget } from "@/lib/marketplace/pick-provider";

/** What the row's online action needs. */
export interface OnlineChoice {
    /** A provider this person holds a key for: the entry to open in chat. */
    use: { entryId: string; provider: string; providerName: string } | null;
    /** Without one, the provider to add a key for. */
    addKey: { provider: string; providerName: string } | null;
}

export interface OnlineRow {
    id: string;
    target: PickTarget | null;
    priceIn: number | null;
    priceOut: number | null;
}

/** A row's price per million tokens in and out together; unpublished prices sort last. Pure. */
function priceOf(row: OnlineRow): number {
    if (row.priceIn === null && row.priceOut === null) return Number.POSITIVE_INFINITY;
    return (row.priceIn ?? 0) + (row.priceOut ?? 0);
}

/**
 * The provider to use (the cheapest one with a key) or else the one to add a
 * key for (the cheapest one Polar can call). Rows Polar cannot call are never
 * offered. Pure.
 */
export function chooseOnline(
    rows: readonly OnlineRow[],
    hasKey: (provider: string) => boolean,
    nameOf: (provider: string) => string = (provider) => provider
): OnlineChoice {
    const callable = rows
        .filter((row): row is OnlineRow & { target: PickTarget } => row.target !== null)
        .sort((a, b) => priceOf(a) - priceOf(b) || a.id.localeCompare(b.id));
    const keyed = callable.find((row) => hasKey(row.target.provider));
    if (keyed)
        return {
            use: {
                entryId: keyed.id,
                provider: keyed.target.provider,
                providerName: nameOf(keyed.target.provider)
            },
            addKey: null
        };
    const cheapest = callable[0];
    return {
        use: null,
        addKey: cheapest
            ? { provider: cheapest.target.provider, providerName: nameOf(cheapest.target.provider) }
            : null
    };
}
