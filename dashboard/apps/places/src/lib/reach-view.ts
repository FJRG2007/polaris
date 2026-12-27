import type { PlacesReach } from "./sharing";

/**
 * What a list is cut to for `onlyReachable`: everything for a resident, the
 * listed places' things for one under a limit, what was lent for a visitor.
 */
export function seenBy(
    reach: PlacesReach,
    kind: "cameras" | "devices"
): ReadonlyMap<string, string> | true {
    if (!reach.everything) return reach[kind];
    return reach.within?.[kind] ?? true;
}
