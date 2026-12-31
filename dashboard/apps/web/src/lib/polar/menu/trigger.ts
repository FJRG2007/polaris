/**
 * When the composer's text asks for a menu. "/" only as the first and only
 * word of the box (a path or a command with words after it is a message); "@"
 * where a word starts, so an email address never opens it.
 */

export interface MenuTrigger {
    readonly kind: "slash" | "at";
    readonly query: string;
    /** Where the "/" or "@" is, and where the typed word ends. */
    readonly start: number;
    readonly end: number;
}

const QUERY_MOST = 48;
const BEFORE_AT = /[\s([{"'\u00bf\u00a1,;]/;

export function menuTrigger(value: string, caret: number = value.length): MenuTrigger | null {
    if (value.startsWith("/") && !/\s/.test(value) && !value.slice(1).includes("/")) {
        return { kind: "slash", query: value.slice(1), start: 0, end: value.length };
    }
    const head = value.slice(0, caret);
    const start = head.lastIndexOf("@");
    if (start < 0) return null;
    const query = head.slice(start + 1);
    if (query.length > QUERY_MOST || /[\s@]/.test(query)) return null;
    const before = head[start - 1];
    if (before !== undefined && !BEFORE_AT.test(before)) return null;
    // Inside `code` an "@" is a decorator or a package scope.
    if ((head.slice(0, start).match(/`/g)?.length ?? 0) % 2 === 1) return null;
    const rest = /^[^\s@]*/.exec(value.slice(caret))?.[0] ?? "";
    return { kind: "at", query, start, end: caret + rest.length };
}
