/**
 * Runs of the same event read as one row.
 *
 * A browser that re-binds its key every few minutes, a poller that signs in on a
 * schedule: left alone, each fills a screen with one line repeated. Consecutive
 * entries with the same action, from the same person and session, aimed at the
 * same thing and carrying the same details are one row with a count and the
 * span they cover, expandable to every time it happened.
 *
 * The grouping happens where the pages are read (`queryAudit`), so a page is a
 * page of rows rather than of entries. A run longer than one read can scan still
 * splits across two pages, and so does one whose newest end arrived after its
 * oldest was read; `mergeAdjacent` joins those where the pages meet, on the
 * screen that holds both.
 *
 * Pure and free of server imports: the server and the browser both use it.
 */

/** One time a collapsed event happened. */
export interface AuditOccurrence {
    readonly id: string;
    /** ISO 8601. */
    readonly at: string;
}

/** The most occurrences one row carries for expanding. A run longer than this
 *  still counts every entry; the list says how many more there were. */
export const OCCURRENCES_KEPT = 50;

/** What `mergeAdjacent` needs of an entry. */
export interface Collapsible {
    readonly id: string;
    /** The newest time in the run. */
    readonly at: string;
    /** Equal for entries that are the same event; see `queryAudit`. */
    readonly collapseKey: string;
    /** How many entries the row stands for; 1 for one. */
    readonly count: number;
    /** The oldest time in the run. */
    readonly firstAt: string;
    /** Newest first, at most `OCCURRENCES_KEPT`. Empty for a single entry. */
    readonly occurrences: readonly AuditOccurrence[];
}

/** The occurrences of a row, including its own when it stands alone. */
function timesOf(entry: Collapsible): readonly AuditOccurrence[] {
    return entry.occurrences.length > 0 ? entry.occurrences : [{ id: entry.id, at: entry.at }];
}

/** `older` folded into `newer`: the newer keeps its identity and its newest time. */
export function foldInto<T extends Collapsible>(newer: T, older: Collapsible): T {
    return {
        ...newer,
        count: newer.count + older.count,
        firstAt: older.firstAt,
        occurrences: [...timesOf(newer), ...timesOf(older)].slice(0, OCCURRENCES_KEPT)
    };
}

/**
 * Neighbors that are the same event joined into one row, newest first as they
 * came. Only neighbors: the same event either side of a different one is two
 * runs, because what happened between them is the point of reading a trail.
 */
export function mergeAdjacent<T extends Collapsible>(entries: readonly T[]): T[] {
    const out: T[] = [];
    for (const entry of entries) {
        const last = out.at(-1);
        // An entry cached before rows carried a key has none, and two of those are
        // not the same event.
        if (
            last &&
            entry.collapseKey &&
            last.collapseKey === entry.collapseKey &&
            last.id !== entry.id
        ) {
            out[out.length - 1] = foldInto(last, entry);
        } else if (!last || last.id !== entry.id) {
            out.push(entry);
        }
    }
    return out;
}
