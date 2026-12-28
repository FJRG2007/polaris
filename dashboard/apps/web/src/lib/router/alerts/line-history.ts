/**
 * What the history of a router's internet lines says: which outage rows a pass
 * opens and closes, and how much of a period a line was up. Pure.
 */

import { keyOf, type Watches } from "./rules";

export interface OpenRow {
    readonly id: string;
    readonly routerId: string;
    readonly line: string;
    readonly startedAt: number;
}

export interface OutageWrites {
    readonly open: { routerId: string; line: string; startedAt: number }[];
    readonly close: { id: string; endedAt: number }[];
}

/**
 * Brings the open rows to what is watched now, so a line already down on first
 * sight gets a row and a row nobody closed is closed. A line that is gone from
 * its router is closed too. A router that did not answer keeps its lines in
 * `watches`, so theirs stay as they were.
 */
export function outageWrites(
    open: readonly OpenRow[],
    watches: Watches,
    now: number
): OutageWrites {
    const lines = new Map<string, { scope: string; name: string; watch: Watches[string] }>(
        Object.entries(watches).flatMap(([key, watch]) => {
            const parts = keyOf(key);
            return parts?.subject === "line"
                ? [[`${parts.scope}:${parts.name}`, { ...parts, watch }]]
                : [];
        })
    );
    const held = new Set<string>();
    const close: OutageWrites["close"] = [];
    for (const row of open) {
        const id = `${row.routerId}:${row.line}`;
        const watch = lines.get(id)?.watch;
        if (watch && !watch.up && !held.has(id)) {
            held.add(id);
            continue;
        }
        const ended = watch?.up ? (watch.changedAt ?? watch.since) : now;
        close.push({ id: row.id, endedAt: Math.max(row.startedAt, ended) });
    }
    const opening: OutageWrites["open"] = [];
    for (const [id, { scope, name, watch }] of lines)
        if (!watch.up && !held.has(id))
            opening.push({
                routerId: scope,
                line: name,
                startedAt: watch.changedAt ?? watch.since
            });
    return { open: opening, close };
}

/**
 * The share of the last `windowMs` the line was up, counting only the part it
 * was watched; null when none of it was.
 */
export function uptimeShare(
    outages: readonly { readonly from: number; readonly to: number | null }[],
    watchedFrom: number | null,
    windowMs: number,
    now: number
): number | null {
    if (watchedFrom === null) return null;
    const start = Math.max(now - windowMs, watchedFrom);
    if (start >= now) return null;
    const down = outages.reduce(
        (sum, one) => sum + Math.max(0, Math.min(one.to ?? now, now) - Math.max(one.from, start)),
        0
    );
    return Math.max(0, 1 - down / (now - start));
}
