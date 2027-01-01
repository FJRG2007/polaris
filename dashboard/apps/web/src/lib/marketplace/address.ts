/**
 * The marketplace's filters in its address, so another screen can open it
 * narrowed - Local models' "Find models" opens it on what runs on a computer
 * or a server - and an old link to a search lands on the same list.
 *
 * Only known values are read; anything else is dropped, never passed on.
 *
 * Pure.
 */

import type { Filters } from "@/components/polar/model-market-filters";
import {
    MARKET_KINDS,
    MARKET_RUNS_ON,
    MARKET_SIZES,
    type MarketSize
} from "@/lib/marketplace/search";
import { PLACE_ORDERS, type PlaceOrder } from "@/lib/marketplace/place-order";

/** Where the person's own marketplace lives. */
export const MARKETPLACE_PATH = "/polar/settings/marketplace";

const SIZES = Object.keys(MARKET_SIZES) as MarketSize[];

function listed<T extends string>(raw: string | null, allowed: readonly T[]): T[] {
    if (!raw) return [];
    return [
        ...new Set(
            raw
                .split(",")
                .filter((value): value is T => (allowed as readonly string[]).includes(value))
        )
    ];
}

/** The order by machine an address asks for, or null. Pure. */
export function orderFromAddress(params: Pick<URLSearchParams, "get"> | null): PlaceOrder | null {
    const raw = params?.get("order");
    return PLACE_ORDERS.find((order) => order === raw) ?? null;
}

/** The filters an address names. Pure. */
export function filtersFromAddress(params: Pick<URLSearchParams, "get"> | null): Partial<Filters> {
    if (!params) return {};
    const out: Partial<Filters> = {};
    const q = params.get("q")?.trim().slice(0, 100);
    if (q) out.q = q;
    const runsOn = listed(params.get("runsOn"), MARKET_RUNS_ON);
    if (runsOn.length > 0) out.runsOn = runsOn;
    const size = listed(params.get("size"), SIZES);
    if (size.length > 0) out.size = size;
    const kind = listed(params.get("kind"), MARKET_KINDS);
    if (kind.length > 0) out.kind = kind;
    if (params.get("openWeights") === "1") out.openWeights = true;
    if (params.get("uncensored") === "1") out.uncensored = true;
    return out;
}

/** The marketplace's address with these filters. Pure. */
export function marketplaceHref(
    filters: Partial<Pick<Filters, "q" | "runsOn" | "size" | "kind" | "openWeights" | "uncensored">>,
    order: PlaceOrder | null = null
): string {
    const params = new URLSearchParams();
    if (order) params.set("order", order);
    if (filters.q?.trim()) params.set("q", filters.q.trim());
    if (filters.runsOn?.length) params.set("runsOn", filters.runsOn.join(","));
    if (filters.size?.length) params.set("size", filters.size.join(","));
    if (filters.kind?.length) params.set("kind", filters.kind.join(","));
    if (filters.openWeights) params.set("openWeights", "1");
    if (filters.uncensored) params.set("uncensored", "1");
    const query = params.toString();
    return query ? `${MARKETPLACE_PATH}?${query}` : MARKETPLACE_PATH;
}

/** Where a search on Local models (`?q=`, `?tab=discover`) went: the marketplace, on what runs on a server. Null for any other address. Pure. */
export function oldSearchTarget(params: {
    q?: string | string[];
    tab?: string | string[];
}): string | null {
    const q = typeof params.q === "string" ? params.q : undefined;
    const tab = typeof params.tab === "string" ? params.tab : undefined;
    if (q === undefined && tab !== "discover" && tab !== "search") return null;
    return marketplaceHref({ q, runsOn: ["server"] });
}
