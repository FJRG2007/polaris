/** What the bar along the bottom shows, and what somebody took off it. Kept on
 *  this device, so the ones taken off are stored: a new one is shown. */

export const STATUS_ITEMS = ["usage", "ports", "resources", "connections", "terminal", "commands", "asking", "working"] as const;
export type StatusItem = (typeof STATUS_ITEMS)[number];

export function parseHidden(kept: string | null): readonly StatusItem[] {
    const names = (kept ?? "").split(",");
    return STATUS_ITEMS.filter((item) => names.includes(item));
}

export function toggleHidden(
    hidden: readonly StatusItem[],
    item: StatusItem
): readonly StatusItem[] {
    return STATUS_ITEMS.filter((name) => (name === item) !== hidden.includes(name));
}
