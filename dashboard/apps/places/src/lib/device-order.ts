/**
 * The order a person puts a place's devices in. One list per person and place,
 * of the same `<kind>:<id>` keys as favorites, so the Overview's rooms and the
 * devices screen's tabs read one arrangement.
 *
 * Pure and client-safe.
 */

/** The most keys one save carries or one list keeps. */
export const ORDER_LIMIT = 5000;

/** `items` as the person arranged them; what was never arranged keeps its own
 *  order, after what was. */
export function applyOrder<T>(
    items: readonly T[],
    keyOf: (item: T) => string,
    order: readonly string[]
): T[] {
    const rank = new Map(order.map((key, index) => [key, index]));
    const at = (item: T) => rank.get(keyOf(item)) ?? order.length;
    return [...items].sort((left, right) => at(left) - at(right));
}

/** `moved` is some of the list in its new order (one room, one tab): it fills the
 *  places those keys held, and everything else stays where it was. */
export function mergeOrder(stored: readonly string[], moved: readonly string[]): string[] {
    const next = [...new Set(moved)];
    const incoming = new Set(next);
    const known = new Set(stored);
    const all = [...stored, ...next.filter((key) => !known.has(key))];
    let taken = 0;
    return all.map((key) => (incoming.has(key) ? next[taken++]! : key));
}

/** `keys` with `from` moved to where `to` is. */
export function moveKey(keys: readonly string[], from: string, to: string): string[] {
    const source = keys.indexOf(from);
    const target = keys.indexOf(to);
    if (source < 0 || target < 0 || source === target) return [...keys];
    const next = [...keys];
    next.splice(source, 1);
    next.splice(target, 0, from);
    return next;
}

/** `keys` with `key` one step earlier or later. */
export function stepKey(keys: readonly string[], key: string, delta: -1 | 1): string[] {
    const other = keys[keys.indexOf(key) + delta];
    return keys.includes(key) && other ? moveKey(keys, key, other) : [...keys];
}
