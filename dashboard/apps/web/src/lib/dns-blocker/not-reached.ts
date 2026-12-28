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

/** A network of a managed router, as the Filter screen offers it. */
export interface FilterNetwork {
    readonly routerId: string;
    readonly id: string;
    readonly name: string;
    readonly cidr: string;
    readonly gateway: string;
    /** Its DNS is already sent to the filter. */
    readonly filtered: boolean;
    /** Polaris sits on it, so its lookups arrive under the router's address. */
    readonly legged: boolean;
    /** DHCP already gives its devices the filter's address. */
    readonly handedOut: boolean;
    /** RouterOS can watch the filter, so it can be sent there. */
    readonly supported: boolean;
}

/** Every lookup comes from the router, so no rule can tell devices apart. */
export interface RouterOnly {
    readonly address: string;
    /** The routers the button sets up. Empty once devices were given the filter:
     *  they pick it up as they reconnect. */
    readonly routerIds: readonly string[];
}

export function routerOnly(
    seen: readonly { readonly address: string }[],
    networks: readonly FilterNetwork[]
): RouterOnly | null {
    const address = seen.length === 1 ? seen[0]!.address : null;
    if (!address || !networks.some((one) => one.gateway === address && one.supported)) return null;
    const pending = networks.filter((one) => one.supported && !(one.filtered && one.handedOut));
    return { address, routerIds: [...new Set(pending.map((one) => one.routerId))] };
}
