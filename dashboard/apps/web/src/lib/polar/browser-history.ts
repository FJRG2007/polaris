/** The addresses a session's browser showed, newest first, kept on this browser.
 *  Pure, so it is asserted in a test. */

export interface Visit {
    readonly url: string;
    readonly title: string;
}

export const VISITS_MAX = 50;

export const visitsKey = (sessionId: string): string => `polar-browser-history:${sessionId}`;

/** With the address first; only web addresses are kept, and never twice. */
export function visited(list: readonly Visit[], url: string, title: string): readonly Visit[] {
    if (!/^https?:\/\//i.test(url) || url.length > 2048) return list;
    const kept = { url, title: title.slice(0, 200) };
    if (list[0]?.url === url && list[0].title === kept.title) return list;
    return [kept, ...list.filter((one) => one.url !== url)].slice(0, VISITS_MAX);
}

export function parseVisits(stored: string | null): readonly Visit[] {
    try {
        const read: unknown = JSON.parse(stored ?? "[]");
        if (!Array.isArray(read)) return [];
        return read
            .reverse()
            .reduce<readonly Visit[]>(
                (list, one: { url?: unknown; title?: unknown }) =>
                    typeof one?.url === "string"
                        ? visited(list, one.url, typeof one.title === "string" ? one.title : "")
                        : list,
                []
            );
    } catch {
        return [];
    }
}
