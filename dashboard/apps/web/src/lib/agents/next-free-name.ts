/** The most a suggestion may take before a number is appended. */
const DEFAULT_MAX = 20;

/**
 * The first name for `base` that is not in `taken`: the base itself when it is
 * free, then "base-2", "base-3" and so on. `taken` holds lowercased, trimmed
 * names (the screens' own convention), so the comparison ignores case. The base
 * is shortened when the suffix would push the result past `max`. The server
 * still enforces uniqueness; this is only so the pre-filled name is a good one.
 */
export function nextFreeName(
    base: string,
    taken: ReadonlySet<string>,
    options: { separator?: string; max?: number } = {}
): string {
    const separator = options.separator ?? "-";
    const max = options.max ?? DEFAULT_MAX;
    const root = base.trim();
    const free = (name: string) => !taken.has(name.trim().toLowerCase());
    if (root !== "" && root.length <= max && free(root)) return root;
    for (let index = 2; index < 10_000; index++) {
        const suffix = `${separator}${index}`;
        const name = `${root.slice(0, Math.max(1, max - suffix.length)).trimEnd()}${suffix}`;
        if (free(name)) return name;
    }
    return root;
}

/** Whether `name` is already in `taken` (lowercased, trimmed names). */
export function nameIsTaken(name: string, taken: ReadonlySet<string> | undefined): boolean {
    return taken !== undefined && name.trim() !== "" && taken.has(name.trim().toLowerCase());
}

/** What a sign-in dialog's label field opens with: the next free name for the
 *  login's own label, or empty when the caller has no names to avoid. */
export function signinLabelDefault(label: string, taken: ReadonlySet<string> | undefined): string {
    return taken === undefined ? "" : nextFreeName(keyNameBase(label), taken);
}

/** A provider's display name as a key name: the shape `modelKeyNameSchema`
 *  accepts (letters, digits, hyphen, underscore), never longer than it allows. */
export function keyNameBase(label: string): string {
    return label
        .trim()
        .replace(/[^A-Za-z0-9_-]+/g, "-")
        .replace(/^[^A-Za-z0-9]+|-+$/g, "")
        .slice(0, DEFAULT_MAX);
}
