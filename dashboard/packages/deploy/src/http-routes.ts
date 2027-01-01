/**
 * What each address of an app answers and how fast, from its access log.
 *
 * `/orders/1841` and `/orders/1842` are one route with two orders, so the parts
 * of a path that look like an identifier are folded into one. Nothing is asked of
 * the app: a part is an identifier by its shape, or because the same place in the
 * path holds more different values than anybody writes by hand.
 */

import type { HttpLogEntry } from "./http-logs.js";

export interface HttpRouteStats {
    readonly method: string;
    /** The path with its identifiers as `:id`, and no query. */
    readonly route: string;
    readonly requests: number;
    /** Different addresses that asked for it. */
    readonly callers: number;
    /** Answers from 500 on: the app failed. */
    readonly failed: number;
    /** Answers from 400 to 499: it refused. */
    readonly refused: number;
    /** Milliseconds, over the requests that say how long they took. */
    readonly p50: number | null;
    readonly p95: number | null;
    readonly p99: number | null;
}

/** Different values one place of a path may hold before it is an identifier. */
const SPREAD = 30;
const MAX_PARTS = 12;
const MAX_CALLERS = 10_000;

const IDENTIFIERS = [
    /^\d+$/,
    /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i,
    /^[0-9a-f]{16,}$/i,
    // ULIDs, nano ids, tokens: long, and mixing letters and digits.
    /^(?=.*\d)(?=.*[a-z])[\w-]{20,}$/i
];

const isIdentifier = (part: string) => IDENTIFIERS.some((shape) => shape.test(part));

function partsOf(path: string): string[] {
    const clean = path.replace(/^https?:\/\/[^/]+/i, "").split(/[?#]/)[0]!;
    const parts = clean.split("/").filter(Boolean);
    const kept = parts.slice(0, MAX_PARTS).map((part) => (isIdentifier(part) ? ":id" : part));
    return parts.length > MAX_PARTS ? [...kept, "..."] : kept;
}

interface Node {
    readonly children: Map<string, Node>;
}

/**
 * The route of every path. Places with more different values than `SPREAD` are
 * folded level by level, so what comes under a folded one is counted together:
 * `/ana/posts` and `/leo/posts` become one `/:id/posts`.
 */
function routesOf(paths: readonly string[][]): string[] {
    const root: Node = { children: new Map() };
    const folded = new Set<Node>();
    // One level at a time: which node a part hangs from depends on what was
    // folded above it.
    const at: Node[] = paths.map(() => root);
    const names: string[][] = paths.map(() => []);
    const depth = Math.max(0, ...paths.map((parts) => parts.length));
    for (let level = 0; level < depth; level++) {
        const values = new Map<Node, Set<string>>();
        paths.forEach((parts, index) => {
            if (level >= parts.length) return;
            const seen = values.get(at[index]!) ?? new Set();
            seen.add(parts[level]!);
            values.set(at[index]!, seen);
        });
        for (const [node, seen] of values) if (seen.size > SPREAD) folded.add(node);
        paths.forEach((parts, index) => {
            if (level >= parts.length) return;
            const node = at[index]!;
            const name = folded.has(node) ? ":id" : parts[level]!;
            let child = node.children.get(name);
            if (!child) node.children.set(name, (child = { children: new Map() }));
            at[index] = child;
            names[index]!.push(name);
        });
    }
    return names.map((parts) => `/${parts.join("/")}`);
}

/** The value a share of a sorted list is at or under, by nearest rank. */
function percentile(sorted: readonly number[], share: number): number | null {
    if (sorted.length === 0) return null;
    return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)]!;
}

/** The routes of an app over [from, to), the most asked for first. */
export function summarizeRoutes(
    entries: readonly HttpLogEntry[],
    from: number,
    to: number,
    limit = 200
): HttpRouteStats[] {
    const inside = entries.filter((entry) => {
        const at = entry.time ? Date.parse(entry.time) : Number.NaN;
        return at >= from && at < to;
    });
    const names = routesOf(inside.map((entry) => partsOf(entry.path)));
    const groups = new Map<
        string,
        {
            method: string;
            route: string;
            requests: number;
            failed: number;
            refused: number;
            callers: Set<string>;
            took: number[];
        }
    >();
    inside.forEach((entry, index) => {
        const route = names[index]!;
        const key = `${entry.method} ${route}`;
        let group = groups.get(key);
        if (!group) {
            group = {
                method: entry.method,
                route,
                requests: 0,
                failed: 0,
                refused: 0,
                callers: new Set(),
                took: []
            };
            groups.set(key, group);
        }
        group.requests += 1;
        if (entry.status >= 500) group.failed += 1;
        else if (entry.status >= 400) group.refused += 1;
        if (group.callers.size < MAX_CALLERS) group.callers.add(entry.ip);
        if (entry.durationMs !== null) group.took.push(entry.durationMs);
    });
    return [...groups.values()]
        .sort((a, b) => b.requests - a.requests || a.route.localeCompare(b.route))
        .slice(0, limit)
        .map(({ callers, took, ...group }) => {
            const sorted = took.sort((a, b) => a - b);
            return {
                ...group,
                callers: callers.size,
                p50: percentile(sorted, 0.5),
                p95: percentile(sorted, 0.95),
                p99: percentile(sorted, 0.99)
            };
        });
}
