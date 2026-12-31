/**
 * The Code sessions as the sidebar shows them: under the repository they work
 * on, what needs a person first when that order is picked. Pure.
 */

import type { PolarCodeRow } from "@/lib/polar/code";

export const SORTS = ["recent", "attention", "name"] as const;
export type SessionSort = (typeof SORTS)[number];

export interface ProjectGroup {
    /** `owner/name`; empty for sessions with nothing checked out. */
    readonly repo: string;
    /** The name alone, or with its owner when two share it. */
    readonly label: string;
    readonly rows: readonly PolarCodeRow[];
}

const lastOf = (row: PolarCodeRow): string => row.lastAt ?? row.createdAt;

/** What waits for a person, then what is running, then the rest. */
function attention(row: PolarCodeRow, unread: boolean): number {
    if (row.state === "waiting") return 0;
    if (row.state === "failed") return 1;
    if (unread) return 2;
    return row.state === "working" || row.state === "starting" || row.state === "queued" ? 3 : 4;
}

export function projectGroups(
    rows: readonly PolarCodeRow[],
    sort: SessionSort,
    unread: ReadonlySet<string> = new Set()
): ProjectGroup[] {
    const groups = new Map<string, PolarCodeRow[]>();
    for (const row of rows) {
        const list = groups.get(row.repo);
        if (list) list.push(row);
        else groups.set(row.repo, [row]);
    }
    const compare = (a: PolarCodeRow, b: PolarCodeRow): number => {
        if (sort === "name") return a.title.localeCompare(b.title);
        const by =
            sort === "attention"
                ? attention(a, unread.has(a.id)) - attention(b, unread.has(b.id))
                : 0;
        return by || lastOf(b).localeCompare(lastOf(a));
    };
    const names = [...groups.keys()].map((repo) => repo.split("/").at(-1));
    const sorted = [...groups].map(([repo, list]) => {
        const name = repo.split("/").at(-1) ?? repo;
        const shared = names.filter((each) => each === name).length > 1;
        return { repo, label: shared ? repo : name, rows: list.sort(compare) };
    });
    return sorted.sort((a, b) =>
        sort === "name" ? a.label.localeCompare(b.label) : compare(a.rows[0]!, b.rows[0]!)
    );
}
