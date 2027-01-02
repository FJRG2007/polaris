/**
 * The run between the last row picked on its own and this one, in list order:
 * what Shift takes. A row that is gone from the list takes only the one pressed.
 */
export function runBetween(
    ids: readonly string[],
    anchor: string,
    target: string
): readonly string[] {
    const from = ids.indexOf(anchor);
    const to = ids.indexOf(target);
    if (from === -1 || to === -1) return target ? [target] : [];
    return ids.slice(Math.min(from, to), Math.max(from, to) + 1);
}
