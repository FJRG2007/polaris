/**
 * The "it is day / it is night" condition: not a kind of its own, but the sun
 * condition written one of two ways, so a node drawn as that choice stays the
 * block the engine already reads. Pure.
 */

import type * as auto from "./automation-kinds";

export type DayNight = "day" | "night";

const EDGES = {
    day: { after: "sunrise", before: "sunset" },
    night: { after: "sunset", before: "sunrise" }
} as const;

/** The only item of a conditions node's only group. */
function onlyItem(config: unknown): auto.Condition | null {
    const groups = (config as { groups?: auto.ConditionGroup[] } | null)?.groups;
    if (!Array.isArray(groups) || groups.length !== 1) return null;
    const items = groups[0]?.items;
    return items?.length === 1 ? (items[0] ?? null) : null;
}

/** Which of the two a conditions node says; null when it says anything more. */
export function dayNightOf(config: unknown): DayNight | null {
    const item = onlyItem(config);
    if (item?.kind !== "sun" || item.after?.offset || item.before?.offset) return null;
    for (const choice of ["day", "night"] as const)
        if (
            item.after?.event === EDGES[choice].after &&
            item.before?.event === EDGES[choice].before
        )
            return choice;
    return null;
}

/** The node's config with its sun condition set to the choice; the rest is kept. */
export function withDayNight(
    config: Record<string, unknown>,
    choice: DayNight
): Record<string, unknown> {
    const item = onlyItem(config);
    const [group] = (config.groups ?? []) as auto.ConditionGroup[];
    if (!group || item?.kind !== "sun") return config;
    const next = {
        ...item,
        after: { event: EDGES[choice].after },
        before: { event: EDGES[choice].before }
    };
    return { ...config, groups: [{ ...group, items: [next] }] };
}
