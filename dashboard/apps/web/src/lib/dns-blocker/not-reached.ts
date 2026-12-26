/**
 * Whether the Network filter is running with nobody asking it, and what would
 * fix that. A router that hands itself out as DNS and forwards elsewhere leaves
 * the filter working and unused, which looks like a quiet network.
 *
 * Pure: the screen feeds it the log it read and what the routers answered.
 */

import type { QueryFilter } from "./query-log";

/** What the managed RouterOS routers say about sending DNS to the filter. */
export interface FilterReach {
    /** At least one network's DNS is already forced to the filter. */
    readonly forced: boolean;
    /** Routers with networks to force; `supported` when RouterOS can watch the filter. */
    readonly routers: readonly { readonly id: string; readonly supported: boolean }[];
    /** A kept router did not answer, so what it does is unknown. */
    readonly unread: boolean;
}

export type NotReached =
    /** The routers the button forces; none when every one needs a RouterOS update. */
    | { readonly kind: "router"; readonly routerIds: readonly string[] }
    /** No router Polaris manages: devices are given the filter's address by hand. */
    | { readonly kind: "address" };

/** Whether a log read says anything about use: unfiltered, recorded, and empty. */
export function noLookups(
    filter: Omit<QueryFilter, "range" | "page">,
    read: { readonly stats: { readonly queries: number }; readonly logOff: boolean }
): boolean {
    const unfiltered = !filter.search && filter.outcome === "all" && !filter.client && !filter.type;
    return unfiltered && !read.logOff && read.stats.queries === 0;
}

/** The notice to show for a filter with no lookups, or null. */
export function notReached(reach: FilterReach): NotReached | null {
    if (reach.forced) return null;
    if (reach.routers.length > 0)
        return {
            kind: "router",
            routerIds: reach.routers.filter((one) => one.supported).map((one) => one.id)
        };
    return reach.unread ? null : { kind: "address" };
}
