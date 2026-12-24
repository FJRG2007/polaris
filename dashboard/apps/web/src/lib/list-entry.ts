/**
 * When two entries typed into an "add" list are the same one. One comparison for
 * the dialog, which refuses a repeat as it is typed, and for the server, which
 * refuses it again on save. Pure and client-safe.
 */

/**
 * The key of an entry in a list keyed by an address, hostname, domain or URL:
 * surrounding space, case in the host, the scheme, a trailing dot or slash and
 * the scheme's default port do not count, so `https://X/`, `x` and `http://x:80`
 * are one entry. A path and query do count, and keep their case, since a webhook
 * URL's token lives there. Text that is no address still compares, trimmed and
 * lowercased. Email addresses compare with `emailEntryKey` instead.
 */
export function listEntryKey(value: string): string {
    const text = value.trim();
    if (!text) return "";
    const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text)?.[1]?.toLowerCase();
    try {
        const url = new URL(scheme ? text : `https://${text}`);
        if (!url.hostname || url.username || url.password)
            return text.toLowerCase().replace(/\/+$/, "");
        const host = url.hostname.replace(/\.+$/, "");
        const port =
            url.port && url.port !== (scheme === "http" ? "80" : "443") ? `:${url.port}` : "";
        return `${host}${port}${url.pathname.replace(/\/+$/, "")}${url.search}`;
    } catch {
        return text.toLowerCase().replace(/\/+$/, "");
    }
}

/**
 * How many stored entries a server-side repeat check reads, newest first, when the
 * value cannot be matched by the database itself (stored encrypted or as typed).
 */
export const LISTED_SCAN_LIMIT = 500;

/** The key of an email address in a list: trimmed and lowercased. */
export function emailEntryKey(value: string): string {
    return value.trim().toLowerCase();
}

/**
 * The entry already on the list that `typed` repeats, or null. `keyOf` reads the
 * entry's own value and `compare` is the key both sides go through.
 */
export function findListed<T>(
    entries: readonly T[],
    typed: string,
    keyOf: (entry: T) => string,
    compare: (value: string) => string = listEntryKey
): T | null {
    const wanted = compare(typed);
    if (!wanted) return null;
    return entries.find((entry) => compare(keyOf(entry)) === wanted) ?? null;
}
