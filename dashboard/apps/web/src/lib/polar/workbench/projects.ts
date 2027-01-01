/**
 * The sidebar's tree: every project with its Code sessions and its chats, in
 * the grouping, order and filters the person picked. Pure.
 *
 * A project is a repository somebody works on, a folder of chats, or both: a
 * Polar project that names a repository is that repository's group.
 */

import type { PolarCodeRow } from "@/lib/polar/code";
import type { PolarProjectRow } from "@/lib/polar/shared";

export const SORTS = ["recent", "attention", "name", "manual"] as const;
export type SessionSort = (typeof SORTS)[number];

export const GROUPINGS = ["project", "status", "none"] as const;
export type SessionGrouping = (typeof GROUPINGS)[number];

/** What a session is waiting for, in the order the groups are drawn. */
export const STATUSES = ["needs", "working", "unread", "ready", "ended"] as const;
export type SessionStatus = (typeof STATUSES)[number];

/** How the person left the list. */
export interface TreeView {
    readonly group: SessionGrouping;
    readonly sort: SessionSort;
    /** Leave out what already ended. */
    readonly hideEnded: boolean;
    /** Leave out sessions whose machine is asleep. */
    readonly hideAsleep: boolean;
    /** One line a session. */
    readonly compact: boolean;
    /** Only one agent's sessions; empty for every one. */
    readonly agent: string;
    /** Only one machine's sessions; empty for every one. */
    readonly machine: string;
    /** Leave out what a schedule or another session started. */
    readonly hideAutomated: boolean;
    /** Projects kept off the list, by group key. */
    readonly hidden: readonly string[];
}

export const FIRST_VIEW: TreeView = {
    group: "project",
    sort: "recent",
    hideEnded: false,
    hideAsleep: false,
    compact: false,
    agent: "",
    machine: "",
    hideAutomated: false,
    hidden: []
};

/** A view kept in the browser read back; anything else is the first one. */
export function readView(stored: string | null): TreeView {
    let kept: Record<string, unknown>;
    try {
        const parsed: unknown = JSON.parse(stored ?? "");
        if (typeof parsed !== "object" || parsed === null) return FIRST_VIEW;
        kept = parsed as Record<string, unknown>;
    } catch {
        return FIRST_VIEW;
    }
    const one = <T extends string>(from: readonly T[], value: unknown, first: T): T =>
        from.find((each) => each === value) ?? first;
    return {
        group: one(GROUPINGS, kept.group, FIRST_VIEW.group),
        sort: one(SORTS, kept.sort, FIRST_VIEW.sort),
        hideEnded: kept.hideEnded === true,
        hideAsleep: kept.hideAsleep === true,
        compact: kept.compact === true,
        agent: typeof kept.agent === "string" ? kept.agent.slice(0, 80) : "",
        machine: typeof kept.machine === "string" ? kept.machine.slice(0, 200) : "",
        hideAutomated: kept.hideAutomated === true,
        hidden: Array.isArray(kept.hidden)
            ? kept.hidden.filter((key): key is string => typeof key === "string").slice(0, 500)
            : []
    };
}

export interface TreeGroup {
    /** Stable across reads: what folding and hiding remember it by. */
    readonly key: string;
    readonly kind: "project" | "status" | "all";
    /** `owner/name`; empty for one with nothing checked out. */
    readonly repo: string;
    /** The name alone, or with its owner when two share it. Empty for the
     *  sessions with no repository and for a status, which the screen words. */
    readonly label: string;
    /** The Polar project it is, when somebody made one: its chats are here. */
    readonly project: PolarProjectRow | null;
    readonly status: SessionStatus | null;
    readonly rows: readonly PolarCodeRow[];
}

const lastOf = (row: PolarCodeRow): string => row.lastAt ?? row.createdAt;

export function statusOf(row: Pick<PolarCodeRow, "state" | "turnFailed">, unread: boolean): SessionStatus {
    if (row.state === "waiting" || row.state === "failed") return "needs";
    if (row.turnFailed && row.state !== "stopped") return "needs";
    if (row.state === "working" || row.state === "starting" || row.state === "queued")
        return "working";
    if (unread) return "unread";
    return row.state === "idle" ? "ready" : "ended";
}

/** What waits for a person, then what failed, what ended unseen, what is
 *  running, and the rest. */
function attention(row: PolarCodeRow, unread: boolean): number {
    if (row.state === "waiting") return 0;
    if (row.state === "failed" || (row.turnFailed && row.state !== "stopped")) return 1;
    if (unread) return 2;
    return statusOf(row, false) === "working" ? 3 : 4;
}

function comparing(sort: SessionSort, unread: ReadonlySet<string>, order: readonly string[] = []) {
    const placed = new Map(order.map((id, index) => [id, index]));
    return (a: PolarCodeRow, b: PolarCodeRow): number => {
        // One nobody placed yet is new, and goes on top.
        if (sort === "manual")
            return (
                (placed.get(a.id) ?? -1) - (placed.get(b.id) ?? -1) ||
                lastOf(b).localeCompare(lastOf(a))
            );
        if (sort === "name") return a.title.localeCompare(b.title);
        const by =
            sort === "attention"
                ? attention(a, unread.has(a.id)) - attention(b, unread.has(b.id))
                : 0;
        return by || lastOf(b).localeCompare(lastOf(a));
    };
}

/** The sessions a view lists. One that needs a person is never filtered out for
 *  having ended: it is what the list is for. */
export function shownRows(
    rows: readonly PolarCodeRow[],
    view: TreeView,
    unread: ReadonlySet<string>,
    /** The one on screen, listed whatever the filters say. */
    current: string | null = null
): PolarCodeRow[] {
    return rows.filter(
        (row) =>
            row.id === current ||
            ((!view.agent || row.cli === view.agent) &&
            (!view.machine || row.machine === view.machine) &&
            (!view.hideAutomated || !row.automated) &&
            (!view.hideEnded || statusOf(row, unread.has(row.id)) !== "ended") &&
            // One that waits for a person stays, asleep or not.
            (!view.hideAsleep || !row.asleep || statusOf(row, unread.has(row.id)) === "needs"))
    );
}

/** The machines the sessions run on, for the filter. */
export function machinesOf(rows: readonly PolarCodeRow[]): string[] {
    return [...new Set(rows.flatMap((row) => (row.machine ? [row.machine] : [])))].sort();
}

/** The agents the sessions were made with, for the filter. */
export function agentsOf(rows: readonly PolarCodeRow[]): string[] {
    return [...new Set(rows.flatMap((row) => (row.cli ? [row.cli] : [])))].sort();
}

/** Pinned sessions, the newest pin first. */
export function pinnedRows(rows: readonly PolarCodeRow[]): PolarCodeRow[] {
    return rows
        .filter((row) => row.pinnedAt)
        .sort((a, b) => (b.pinnedAt ?? "").localeCompare(a.pinnedAt ?? ""));
}

const NO_REPO = "-";

/** What a group with this repository, or this project alone, is kept by. */
export function groupKey(repo: string, projectId: string | null = null): string {
    return repo || (projectId ? `project:${projectId}` : NO_REPO);
}

/**
 * The tree. Pinned sessions are left to their own section. By project, a Polar
 * project with a repository is that repository's group; a second one about the
 * same repository is a group of its own, with its chats.
 */
export function treeGroups(
    rows: readonly PolarCodeRow[],
    projects: readonly PolarProjectRow[],
    view: TreeView,
    unread: ReadonlySet<string> = new Set(),
    order: readonly string[] = [],
    current: string | null = null
): TreeGroup[] {
    const compare = comparing(view.sort, unread, order);
    // Placing sessions by hand does not shuffle the projects around them.
    const byGroup = view.sort === "manual" ? comparing("recent", unread) : compare;
    const shown = shownRows(rows, view, unread, current).filter((row) => !row.pinnedAt);
    /** A project by itself: its chats, with no session of its own under it. */
    const folder = (project: PolarProjectRow): TreeGroup => ({
        key: groupKey("", project.id),
        kind: "project",
        repo: "",
        label: project.name,
        project,
        status: null,
        rows: []
    });
    const sessions = (
        key: string,
        status: SessionStatus | null,
        of: PolarCodeRow[]
    ): TreeGroup[] =>
        of.length === 0
            ? []
            : [
                  {
                      key,
                      kind: status ? "status" : "all",
                      repo: "",
                      label: "",
                      project: null,
                      status,
                      rows: of.sort(compare)
                  }
              ];
    // The projects' chats are still there when the sessions are grouped otherwise.
    if (view.group === "none") return [...sessions("all", null, shown), ...projects.map(folder)];
    if (view.group === "status")
        return [
            ...STATUSES.flatMap((status) =>
                sessions(
                    `status:${status}`,
                    status,
                    shown.filter((row) => statusOf(row, unread.has(row.id)) === status)
                )
            ),
            ...projects.map(folder)
        ];

    const byRepo = new Map<string, PolarCodeRow[]>();
    for (const row of shown) {
        const list = byRepo.get(row.repo);
        if (list) list.push(row);
        else byRepo.set(row.repo, [row]);
    }
    const about = new Map<string, PolarProjectRow>();
    const alone: PolarProjectRow[] = [];
    for (const project of projects) {
        if (project.repo && !project.shared && !about.has(project.repo))
            about.set(project.repo, project);
        else alone.push(project);
    }
    const repos = [...new Set([...byRepo.keys(), ...about.keys()])];
    const names = repos.map((repo) => repo.split("/").at(-1));
    const groups: TreeGroup[] = [
        ...repos.map((repo) => {
            const project = about.get(repo) ?? null;
            const name = repo.split("/").at(-1) ?? repo;
            const twice = names.filter((each) => each === name).length > 1;
            return {
                key: groupKey(repo),
                kind: "project" as const,
                repo,
                label: project?.name ?? (twice ? repo : name),
                project,
                status: null,
                rows: (byRepo.get(repo) ?? []).sort(compare)
            };
        }),
        ...alone.map(folder)
    ];
    // The ones with sessions by their first; the rest after, as they came.
    return groups
        .map((group, index) => ({ group, index }))
        .sort((a, b) => {
            if (view.sort === "name") return a.group.label.localeCompare(b.group.label);
            const [first, second] = [a.group.rows[0], b.group.rows[0]];
            if (first && second) return byGroup(first, second);
            return Number(Boolean(second)) - Number(Boolean(first)) || a.index - b.index;
        })
        .map(({ group }) => group);
}

/** The most sessions kept in the person's own order. */
export const ORDER_MOST = 1000;

/** The order with one session of `shown` put before or after another of the
 *  same list; null when either is not in it or nothing would move. */
export function placedInOrder(
    order: readonly string[],
    shown: readonly string[],
    id: string,
    target: string,
    after: boolean
): string[] | null {
    if (id === target || !shown.includes(id) || !shown.includes(target)) return null;
    const next = shown.filter((each) => each !== id);
    next.splice(next.indexOf(target) + (after ? 1 : 0), 0, id);
    if (next.every((each, index) => each === shown[index])) return null;
    const listed = new Set(next);
    return [...next, ...order.filter((each) => !listed.has(each))].slice(0, ORDER_MOST);
}

/** The order with one session of `shown` moved a place; null at the end of it. */
export function movedInOrder(
    order: readonly string[],
    shown: readonly string[],
    id: string,
    way: -1 | 1
): string[] | null {
    const at = shown.indexOf(id);
    const to = at + way;
    if (at === -1 || to < 0 || to >= shown.length) return null;
    const next = [...shown];
    [next[at], next[to]] = [next[to]!, next[at]!];
    const listed = new Set(next);
    return [...next, ...order.filter((each) => !listed.has(each))].slice(0, ORDER_MOST);
}
