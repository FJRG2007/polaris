/**
 * The jobs of a run as a graph.
 *
 * GitHub's jobs API names the jobs and says nothing of `needs`, so the edges are
 * read from the workflow file at the run's own commit and the API's job names
 * are matched back to the file's jobs. A name that cannot be matched to exactly
 * one job is drawn on its own, with no edge, rather than guessed at.
 */

import { z } from "zod";
import { parse } from "yaml";

export interface WorkflowJobDef {
    readonly id: string;
    /** `name:` as written, which may hold `${{ }}` expressions, else the id. */
    readonly name: string;
    readonly needs: readonly string[];
    /** The reusable workflow it calls, or null. */
    readonly uses: string | null;
    readonly matrix: boolean;
}

export interface GraphNode {
    readonly key: string;
    readonly label: string;
    /** The run's jobs on this node: one for most, several for a matrix. */
    readonly jobIds: readonly number[];
}

export interface GraphEdge {
    readonly from: string;
    readonly to: string;
}

export interface WorkflowGraph {
    readonly nodes: GraphNode[];
    readonly edges: GraphEdge[];
}

const jobSchema = z.object({
    name: z.union([z.string(), z.number()]).optional(),
    needs: z.union([z.string(), z.array(z.string())]).optional(),
    uses: z.string().optional(),
    strategy: z.object({ matrix: z.unknown() }).partial().optional()
});

const fileSchema = z.object({ jobs: z.record(z.string(), z.unknown()) });

/** A workflow file may be anything at all; one that is not a workflow has no jobs. */
export function parseWorkflowJobs(text: string): WorkflowJobDef[] {
    let document: unknown;
    try {
        document = parse(text, { maxAliasCount: 100 });
    } catch {
        return [];
    }
    const file = fileSchema.safeParse(document);
    if (!file.success) return [];
    return Object.entries(file.data.jobs)
        .slice(0, 256)
        .flatMap(([id, raw]) => {
            const job = jobSchema.safeParse(raw);
            if (!job.success) return [];
            const { name, needs, uses, strategy } = job.data;
            return [
                {
                    id,
                    name: name === undefined ? id : String(name),
                    needs: needs === undefined ? [] : [needs].flat(),
                    uses: uses ?? null,
                    matrix: strategy?.matrix !== undefined
                }
            ];
        });
}

/** The literal text around the `${{ }}` expressions of a name. */
function literals(name: string): string[] {
    const parts: string[] = [];
    let from = 0;
    for (;;) {
        const open = name.indexOf("${{", from);
        const close = open < 0 ? -1 : name.indexOf("}}", open);
        if (close < 0) return [...parts, name.slice(from)];
        parts.push(name.slice(from, open));
        from = close + 2;
    }
}

/** How surely `name` is this job's: exact (3), a matrix instance (2), a templated
 *  name (1), or not at all (0). A name that is all expression matches nothing. */
function rank(def: WorkflowJobDef, name: string): number {
    const parts = literals(def.name);
    if (parts.length === 1) {
        if (name === def.name) return 3;
        return def.matrix && name.startsWith(`${def.name} (`) && name.endsWith(")") ? 2 : 0;
    }
    const first = parts[0] ?? "";
    const last = parts[parts.length - 1] ?? "";
    if (!parts.join("").trim() || !name.startsWith(first) || !name.endsWith(last)) return 0;
    let at = first.length;
    for (const part of parts.slice(1, -1)) {
        const found = name.indexOf(part, at);
        if (found < 0) return 0;
        at = found + part.length;
    }
    return at <= name.length - last.length ? 1 : 0;
}

/** The one job that fits best, or null when none or more than one does. */
function best(defs: readonly WorkflowJobDef[], name: string): WorkflowJobDef | null {
    const ranked = defs.map((def) => ({ def, score: rank(def, name) })).filter((entry) => entry.score > 0);
    const top = Math.max(0, ...ranked.map((entry) => entry.score));
    const winners = ranked.filter((entry) => entry.score === top);
    return winners.length === 1 ? (winners[0]?.def ?? null) : null;
}

type Called = ReadonlyMap<string, readonly WorkflowJobDef[]>;

/** Where a job of the run belongs: the path of ids down to its definition. */
function locate(defs: readonly WorkflowJobDef[], name: string, called: Called, depth: number): string[] | null {
    const whole = best(
        defs.filter((def) => !def.uses),
        name
    );
    if (whole) return [whole.id];
    const split = name.indexOf(" / ");
    if (split < 0 || depth > 3) return null;
    const caller = best(
        defs.filter((def) => def.uses),
        name.slice(0, split)
    );
    if (!caller) return null;
    const inner = called.get(caller.uses as string);
    // A called workflow that cannot be read stays one node under its caller.
    if (!inner) return [caller.id];
    const rest = locate(inner, name.slice(split + 3), called, depth + 1);
    return rest ? [caller.id, ...rest] : null;
}

/** Adds the edges between the groups that have nodes, one workflow level at a
 *  time, and says which groups this level starts from and ends at. */
function connect(
    defs: readonly WorkflowJobDef[],
    prefix: string,
    keys: ReadonlySet<string>,
    called: Called,
    edges: GraphEdge[],
    depth: number
): { sources: string[]; sinks: string[] } {
    const ends = new Map<string, { sources: string[]; sinks: string[] }>();
    for (const def of defs) {
        const key = `${prefix}${def.id}`;
        const inner = def.uses && depth <= 3 ? called.get(def.uses) : undefined;
        const nested = inner ? connect(inner, `${key}/`, keys, called, edges, depth + 1) : null;
        const own = keys.has(key) ? [key] : [];
        ends.set(def.id, {
            sources: nested && nested.sources.length > 0 ? nested.sources : own,
            sinks: nested && nested.sinks.length > 0 ? nested.sinks : own
        });
    }
    const needed = new Set<string>();
    for (const def of defs) {
        for (const need of def.needs) {
            needed.add(need);
            for (const from of ends.get(need)?.sinks ?? []) {
                for (const to of ends.get(def.id)?.sources ?? []) edges.push({ from, to });
            }
        }
    }
    return {
        sources: defs.filter((def) => def.needs.length === 0).flatMap((def) => ends.get(def.id)?.sources ?? []),
        sinks: defs.filter((def) => !needed.has(def.id)).flatMap((def) => ends.get(def.id)?.sinks ?? [])
    };
}

/** The graph of one run. `called` holds the reusable workflows that could be
 *  read, by the `uses` that names them. */
export function runGraph(
    defs: readonly WorkflowJobDef[],
    jobs: ReadonlyArray<{ id: number; name: string }>,
    called: Called = new Map()
): WorkflowGraph {
    const groups = new Map<string, { label: string; jobIds: number[] }>();
    for (const job of jobs) {
        const path = locate(defs, job.name, called, 0);
        const key = path ? path.join("/") : `?${job.id}`;
        const group = groups.get(key);
        if (group) group.jobIds.push(job.id);
        else groups.set(key, { label: path ? (path[path.length - 1] as string) : job.name, jobIds: [job.id] });
    }
    const names = new Map(jobs.map((job) => [job.id, job.name]));
    const nodes = [...groups].map(([key, group]) => ({
        key,
        label: group.jobIds.length === 1 ? (names.get(group.jobIds[0] as number) as string) : group.label,
        jobIds: group.jobIds
    }));
    const edges: GraphEdge[] = [];
    connect(defs, "", new Set(groups.keys()), called, edges, 0);
    return { nodes, edges };
}

/** The graph of a workflow file on its own: its jobs, no run. */
export function fileGraph(defs: readonly WorkflowJobDef[]): WorkflowGraph {
    const ids = new Set(defs.map((def) => def.id));
    return {
        nodes: defs.map((def) => ({ key: def.id, label: literals(def.name).length > 1 ? def.id : def.name, jobIds: [] })),
        edges: defs.flatMap((def) => def.needs.filter((need) => ids.has(need)).map((need) => ({ from: need, to: def.id })))
    };
}
