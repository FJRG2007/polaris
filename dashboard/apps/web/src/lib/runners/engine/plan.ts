/**
 * What a run's jobs need and what comes of them, decided without a database or
 * a machine: the `github` context, what a workflow reads that Polaris cannot
 * give it, when a job is ready, its matrix and concurrency group, and its result.
 */

import type { Job, Workflow } from "./workflow";
import { expandMatrix, type Combination } from "./matrix";
import { condition, HOLE, interpolate, toText, truthy, usesStatus, type Value } from "./expressions";

export type JobResultName = "success" | "failure" | "cancelled" | "skipped";

/** What a run keeps of the event that started it. */
export interface RunContext {
    readonly event: string;
    readonly ref: string;
    readonly sha: string;
    readonly baseRef: string | null;
    readonly number: number | null;
    readonly action: string | null;
    readonly facts: Record<string, unknown>;
}

const record = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value);

/** A number that stands for the run where GitHub's own would be. */
const runId = (uuid: string) => String(Number.parseInt(uuid.replaceAll("-", "").slice(-12), 16));

/** The `event` context: only what was kept of it, so only that may be read. */
function eventPayload(repository: string, context: RunContext): Record<string, Value> {
    const [owner = "", name = ""] = repository.split("/");
    const facts = context.facts as {
        repository?: { default_branch?: string };
        pull_request?: { head?: { repo?: { full_name?: string } | null } };
    };
    const repo = {
        full_name: repository,
        name,
        owner: { login: owner },
        ...(facts.repository?.default_branch ? { default_branch: facts.repository.default_branch } : {})
    };
    if (context.event !== "pull_request") return { ref: context.ref, after: context.sha, repository: repo };
    return {
        action: context.action ?? "",
        number: context.number ?? 0,
        repository: repo,
        pull_request: {
            number: context.number ?? 0,
            head: {
                sha: context.sha,
                ref: context.ref.replace("refs/heads/", ""),
                repo: { full_name: facts.pull_request?.head?.repo?.full_name ?? "" }
            },
            base: { ref: context.baseRef ?? "", repo: { full_name: repository } }
        }
    };
}

export function githubContext(
    run: { id: string; number: number; repoKey: string },
    workflow: string,
    context: RunContext,
    jobId: string
): Record<string, Value> & { repository: string } {
    const pull = context.event === "pull_request";
    // The head commit runs, so the ref names the head too, not GitHub's merge.
    const ref = pull ? `refs/pull/${context.number}/head` : context.ref;
    return {
        repository: run.repoKey,
        repository_owner: run.repoKey.split("/")[0]!,
        server_url: "https://github.com",
        api_url: "https://api.github.com",
        graphql_url: "https://api.github.com/graphql",
        event_name: context.event,
        sha: context.sha,
        ref,
        ref_name: pull ? `${context.number}/head` : ref.replace(/^refs\/(heads|tags)\//, ""),
        ref_type: ref.startsWith("refs/tags/") ? "tag" : "branch",
        head_ref: pull ? context.ref.replace("refs/heads/", "") : "",
        base_ref: pull ? (context.baseRef ?? "") : "",
        workflow,
        job: jobId,
        run_id: runId(run.id),
        run_number: String(run.number),
        run_attempt: "1",
        event: eventPayload(run.repoKey, context)
    };
}

const GITHUB_KEYS = new Set([
    "repository",
    "repository_owner",
    "server_url",
    "api_url",
    "graphql_url",
    "event_name",
    "sha",
    "ref",
    "ref_name",
    "ref_type",
    "head_ref",
    "base_ref",
    "workflow",
    "job",
    "run_id",
    "run_number",
    "run_attempt",
    "event",
    "token",
    "workspace",
    "action",
    "action_path",
    "action_ref",
    "action_repository",
    "action_status",
    "output",
    "env",
    "path",
    "event_path",
    "step_summary",
    "state"
]);

/** Every expression of a value: what is inside `${{ }}`, and a bare `if`. */
function expressions(value: unknown, key: string, into: string[]): void {
    if (typeof value === "string") {
        if (key === "if" && !value.includes("${{")) into.push(value);
        else for (const hole of value.matchAll(HOLE)) into.push(hole[1] ?? "");
    } else if (Array.isArray(value)) {
        for (const item of value) expressions(item, key, into);
    } else if (record(value)) {
        for (const [name, item] of Object.entries(value)) expressions(item, name, into);
    }
}

export interface References {
    readonly secrets: readonly string[];
    readonly vars: readonly string[];
    /** What is read that Polaris cannot give. */
    readonly missing: readonly string[];
}

const REFERENCE = /(?<![\w.'-])(github|secrets|vars)((?:\.[\w*-]+|\[[^\]]*\])*)/gi;

/** What some text of a workflow reads out of `github`, `secrets` and `vars`. */
export function references(of: unknown, context: RunContext, repository: string): References {
    const found: string[] = [];
    expressions(of, "", found);
    const secrets = new Set<string>();
    const vars = new Set<string>();
    const missing = new Set<string>();
    const payload = eventPayload(repository, context);
    for (const expression of found) {
        const bare = expression.replace(/\[\s*'([\w-]+)'\s*\]/g, ".$1").replace(/'(?:[^']|'')*'/g, "''");
        for (const match of bare.matchAll(REFERENCE)) {
            const root = match[1]!.toLowerCase();
            const path = match[2]!;
            const parts = path.split(".").filter(Boolean);
            if (path.includes("[") || parts.length === 0) {
                // The whole of it, or a key worked out while running.
                if (root !== "vars") missing.add(`${root}${path}`);
                continue;
            }
            if (root === "secrets") {
                if (parts[0]!.toUpperCase() !== "GITHUB_TOKEN") secrets.add(parts[0]!);
            } else if (root === "vars") {
                vars.add(parts[0]!);
            } else if (!GITHUB_KEYS.has(parts[0]!.toLowerCase())) {
                missing.add(`github.${parts[0]}`);
            } else if (parts[0]!.toLowerCase() === "event") {
                let at: Value | undefined = payload;
                for (const part of parts.slice(1)) {
                    at = record(at) ? (at[part] as Value | undefined) : undefined;
                    if (at === undefined) {
                        missing.add(`github.${parts.join(".")}`);
                        break;
                    }
                }
            }
        }
    }
    return { secrets: [...secrets], vars: [...vars], missing: [...missing] };
}

/** One job of a run as its rows stand. */
export interface JobRow {
    readonly jobId: string;
    readonly index: number;
    readonly state: string;
    readonly result: string | null;
    readonly allowFailure: boolean;
    readonly outputs: unknown;
}

export interface NeededJob {
    readonly result: JobResultName;
    readonly outputs: Record<string, string>;
}

/** A job's result over all its rows, or null while any is still to end. */
export function jobResult(rows: readonly JobRow[]): NeededJob | null {
    if (rows.length === 0 || rows.some((row) => row.state !== "done")) return null;
    const failed = rows.some((row) => row.result === "failure" && !row.allowFailure);
    const result: JobResultName = failed
        ? "failure"
        : rows.some((row) => row.result === "cancelled")
          ? "cancelled"
          : rows.every((row) => row.result === "skipped")
            ? "skipped"
            : "success";
    const outputs: Record<string, string> = {};
    // As GitHub merges a matrix's: a later value wins, an empty one never does.
    for (const row of [...rows].sort((a, b) => a.index - b.index)) {
        for (const [name, value] of Object.entries((row.outputs ?? {}) as Record<string, string>)) {
            if (value !== "" || !(name in outputs)) outputs[name] = value;
        }
    }
    return { result, outputs };
}

function ancestors(workflow: Workflow, job: Job, into = new Set<string>()): Set<string> {
    for (const id of job.needsIds) {
        if (into.has(id)) continue;
        into.add(id);
        const needed = workflow.jobs.find((other) => other.id === id);
        if (needed) ancestors(workflow, needed, into);
    }
    return into;
}

/** The result of every job already over, and whether `job` can be decided. */
export function neededBy(
    workflow: Workflow,
    job: Job,
    rows: readonly JobRow[]
): { ready: boolean; needs: Record<string, NeededJob>; above: readonly JobResultName[] } {
    const over = (id: string) => jobResult(rows.filter((row) => row.jobId === id));
    const needs: Record<string, NeededJob> = {};
    for (const id of job.needsIds) {
        const done = over(id);
        if (!done) return { ready: false, needs: {}, above: [] };
        needs[id] = done;
    }
    const above = [...ancestors(workflow, job)].map((id) => over(id)?.result ?? "skipped");
    return { ready: true, needs, above };
}

type Values = Record<string, Value>;

/** Whether the job's `if` lets it run. */
export function jobRuns(
    job: Job,
    values: Values,
    above: readonly JobResultName[],
    cancelled: boolean
): boolean {
    const text = job.if === undefined ? "" : String(job.if);
    const bare = text.trim().replace(/^\$\{\{([\s\S]*)\}\}$/, "$1");
    // A job after one that was skipped is skipped too, unless its `if` asks.
    if (above.includes("skipped") && !(bare.trim() && usesStatus(bare))) return false;
    return condition(text, {
        values,
        status: { failed: above.includes("failure"), cancelled: cancelled || above.includes("cancelled") }
    });
}

/** A value with every `${{ }}` in it filled in. */
export function filled(of: unknown, values: Values): Value {
    if (typeof of === "string") return of.includes("${{") ? interpolate(of, { values }) : of;
    if (Array.isArray(of)) return of.map((item) => filled(item, values));
    if (record(of)) {
        return Object.fromEntries(Object.entries(of).map(([key, item]) => [key, filled(item, values)]));
    }
    return (of ?? null) as Value;
}

export interface Expansion {
    readonly combinations: ReadonlyArray<Combination | null>;
    readonly failFast: boolean;
    readonly maxParallel: number;
}

export function expansion(job: Job, values: Values): Expansion {
    const strategy = job.strategy;
    const matrix = strategy?.matrix === undefined ? null : filled(strategy.matrix, values);
    if (matrix !== null && !record(matrix)) throw new Error("strategy.matrix must be a map");
    const combinations = matrix === null ? [null] : expandMatrix(matrix as Values);
    const failFast = strategy?.["fail-fast"] === undefined ? true : truthy(filled(strategy["fail-fast"], values));
    const limit = Number(filled(strategy?.["max-parallel"] ?? 0, values));
    return {
        combinations: combinations.length ? combinations : [null],
        failFast,
        maxParallel: limit > 0 ? limit : Number.MAX_SAFE_INTEGER
    };
}

export function jobName(job: Job, values: Values, combination: Combination | null): string {
    const named = job.name !== undefined ? toText(filled(job.name, values)) : job.id;
    if (!combination || job.name?.includes("${{")) return named;
    return `${named} (${Object.values(combination).map((value) => toText(value)).join(", ")})`;
}

export interface Concurrency {
    readonly group: string;
    readonly cancelInProgress: boolean;
}

/** A `concurrency` key, of a workflow or a job. */
export function concurrency(of: unknown, values: Values): Concurrency | null {
    if (of === undefined || of === null) return null;
    const given = record(of) ? of : { group: of };
    const group = toText(filled(given.group ?? "", values)).toLowerCase();
    if (!group) return null;
    const cancel = given["cancel-in-progress"];
    return { group, cancelInProgress: cancel === undefined ? false : truthy(filled(cancel, values)) };
}

const LEVELS = new Set(["read", "write"]);

/** What the job's repository token is asked for. */
export function tokenPermissions(workflow: Workflow, job: Job): Record<string, "read" | "write"> {
    const given = job.permissions ?? workflow.permissions;
    if (given === undefined || given === null) return { contents: "read", metadata: "read" };
    if (!record(given)) throw new Error(`permissions: ${toText(given as Value)} is not supported, name each one`);
    const out: Record<string, "read" | "write"> = { metadata: "read" };
    for (const [name, level] of Object.entries(given)) {
        if (level === "none") continue;
        if (typeof level !== "string" || !LEVELS.has(level)) throw new Error(`permissions.${name} cannot be read`);
        out[name.replaceAll("-", "_")] = level as "read" | "write";
    }
    return out;
}

const HOSTED = /^ubuntu-(latest|\d\d\.04)$/i;

/** Whether a pool with these labels can stand for the job's `runs-on`. An Ubuntu
 *  image of GitHub's is taken over: that is what running without it is for. */
export function runsHere(runsOn: readonly string[], labels: readonly string[]): boolean {
    const has = new Set(["self-hosted", "linux", "x64", ...labels].map((label) => label.toLowerCase()));
    return runsOn.length > 0 && runsOn.every((label) => HOSTED.test(label) || has.has(label.toLowerCase()));
}
