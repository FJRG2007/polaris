/**
 * The previous value, when a fresh read says the same thing.
 *
 * Every full read of the chat lists used to hand the provider new spaces,
 * headings, blocked and friends - equal, but new - and a new value is a redraw of
 * everything that reads the chat state, on every return to the app and after
 * every change somebody made (BUG-0235). Pure.
 */

/** `current` when `next` holds the same entries, `next` otherwise. Compared by
 *  value: these are small lists read from JSON, so the text is the content. */
export function keptList<T>(current: readonly T[], next: readonly T[]): readonly T[] {
    if (current === next) return current;
    if (current.length !== next.length) return next;
    return JSON.stringify(current) === JSON.stringify(next) ? current : next;
}

/** `current` when it holds exactly `next`'s ids, a new set of them otherwise. */
export function keptSet(current: ReadonlySet<string>, next: readonly string[]): ReadonlySet<string> {
    const fresh = new Set(next);
    if (fresh.size !== current.size) return fresh;
    for (const id of fresh) if (!current.has(id)) return fresh;
    return current;
}
