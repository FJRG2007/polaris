/** Component groups and the order of things on a page. Pure. */

export const GROUP_COLLAPSE = ["expanded", "collapsed", "incident"] as const;
export type GroupCollapse = (typeof GROUP_COLLAPSE)[number];

/** Whether a group starts open, from its setting and its parts' states. */
export function groupOpen(collapse: GroupCollapse, states: readonly string[]): boolean {
    if (collapse === "incident") {
        return states.some((state) => state !== "operational" && state !== "unknown");
    }
    return collapse === "expanded";
}

/**
 * The ids in their new order after moving one a step, or null when it is
 * already at that end or is not there.
 */
export function moved(
    ids: readonly string[],
    id: string,
    direction: "up" | "down"
): string[] | null {
    const from = ids.indexOf(id);
    const to = from + (direction === "up" ? -1 : 1);
    if (from < 0 || to < 0 || to >= ids.length) return null;
    const next = [...ids];
    next[from] = ids[to]!;
    next[to] = id;
    return next;
}
