/**
 * Putting a list in an order of one's own, one step at a time (the menu's
 * categories, or a category's products): pure, so the screen and its tests
 * share it.
 */

/** The ids with the one at `index` moved `delta` places (clamped to the ends); the same array when nothing moves. */
export function moveItem<T>(list: readonly T[], index: number, delta: number): readonly T[] {
    const to = Math.min(Math.max(index + delta, 0), list.length - 1);
    if (index < 0 || index >= list.length || to === index) return list;
    const next = [...list];
    const [item] = next.splice(index, 1);
    next.splice(to, 0, item as T);
    return next;
}

/** Whether two orders are the same, so Save stays off until something moved. */
export function sameOrder(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((id, i) => id === b[i]);
}
