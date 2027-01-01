/**
 * Reading a repository's workflow runs from GitHub for the Runners screens.
 *
 * Many tabs ask the same thing every few seconds, so identical reads share one
 * request, an answer is reused for a moment, and after that GitHub is asked with
 * the ETag it gave: a `304` costs nothing against the rate limit. Nothing here
 * is stored, and every string that comes back is somebody else's text.
 */

import { z } from "zod";
import { cleanLog } from "./log-text";
import { github, type CiRepo } from "./ci-repos";
import { parseWorkflowJobs, runGraph, type WorkflowGraph, type WorkflowJobDef } from "./workflow-graph";

export type Repo = Pick<CiRepo, "owner" | "repo">;

/** Why GitHub did not answer, said to the reader. */
export type Problem = "forbidden" | "missing" | "limited" | "github";

export type Read<T> = { data: T; problem?: Problem } | { data?: undefined; problem: Problem };

interface Held {
    at: number;
    etag: string | null;
    data: unknown;
    next: number | null;
}

/** A page of jobs is hundreds of kilobytes, so this is tens of megabytes at most. */
const MAX_HELD = 100;
const held = new Map<string, Held>();
const asking = new Map<string, Promise<Read<Held>>>();

export function forgetReads(repo: Repo): void {
    for (const key of held.keys()) if (key.startsWith(`${repo.owner}/${repo.repo}/`)) held.delete(key);
}

export function problemOf(res: Response): Problem {
    if (res.status === 429 || res.headers.get("x-ratelimit-remaining") === "0" || res.headers.has("retry-after")) {
        return "limited";
    }
    if (res.status === 403 || res.status === 401) return "forbidden";
    return res.status === 404 ? "missing" : "github";
}

/** The next page's number, from GitHub's `Link` header. */
function nextPage(res: Response): number | null {
    const link = res.headers
        .get("link")
        ?.split(",")
        .find((part) => part.includes('rel="next"'));
    if (!link) return null;
    const url = link.slice(link.indexOf("<") + 1, link.indexOf(">"));
    return Number(new URL(url).searchParams.get("page")) || null;
}

async function ask(key: string, repo: Repo, path: string, raw: boolean): Promise<Read<Held>> {
    const last = held.get(key);
    let res: Response;
    let body: unknown;
    try {
        const headers: Record<string, string> = {};
        if (last?.etag) headers["If-None-Match"] = last.etag;
        if (raw) headers.Accept = "application/vnd.github.raw+json";
        res = await github(repo, path, { headers });
        if (res.ok) body = raw ? await res.text() : await res.json();
    } catch {
        return last ? { data: last, problem: "github" } : { problem: "github" };
    }
    if (res.status === 304 && last) {
        last.at = Date.now();
        return { data: last };
    }
    if (!res.ok) {
        const problem = problemOf(res);
        // Something deleted is not shown from memory; a limit or an outage is.
        if (problem === "missing" || problem === "forbidden") held.delete(key);
        return last && (problem === "limited" || problem === "github") ? { data: last, problem } : { problem };
    }
    const entry: Held = { at: Date.now(), etag: res.headers.get("etag"), data: body, next: nextPage(res) };
    held.delete(key);
    held.set(key, entry);
    if (held.size > MAX_HELD) held.delete(held.keys().next().value as string);
    return { data: entry };
}

export async function read(repo: Repo, path: string, freshMs: number, raw = false): Promise<Read<Held>> {
    const key = `${repo.owner}/${repo.repo}${path}`;
    const last = held.get(key);
    if (last && Date.now() - last.at < freshMs) return { data: last };
    let pending = asking.get(key);
    if (!pending) {
        pending = ask(key, repo, path, raw).finally(() => asking.delete(key));
        asking.set(key, pending);
    }
    return pending;
}

export function shaped<S extends z.ZodTypeAny, T>(
    answer: Read<Held>,
    schema: S,
    map: (body: z.output<S>, next: number | null) => T
): Read<T> {
    if (!answer.data) return { problem: answer.problem as Problem };
    const parsed = schema.safeParse(answer.data.data);
    if (!parsed.success) return { problem: "github" };
    return { data: map(parsed.data, answer.data.next), problem: answer.problem };
}

const text = z.string().nullish();

const runSchema = z.object({
    id: z.number(),
    run_number: z.number(),
    run_attempt: z.number().optional(),
    name: text,
    display_title: text,
    path: text,
    head_branch: text,
    head_sha: z.string(),
    event: z.string(),
    status: text,
    conclusion: text,
    actor: z.object({ login: z.string() }).nullish(),
    pull_requests: z.array(z.object({ number: z.number() })).nullish(),
    head_commit: z.object({ message: z.string() }).nullish(),
    created_at: z.string(),
    run_started_at: text,
    updated_at: z.string(),
    head_repository: z.object({ full_name: z.string() }).nullish(),
    referenced_workflows: z.array(z.object({ path: z.string(), sha: z.string() })).nullish()
});

export interface RunView {
    id: number;
    number: number;
    attempt: number;
    workflow: string;
    /** The workflow file's path in the repository, or null. */
    path: string | null;
    subject: string;
    branch: string | null;
    sha: string;
    pullRequest: number | null;
    actor: string | null;
    event: string;
    status: string;
    conclusion: string | null;
    startedAt: string;
    finishedAt: string | null;
    /** "owner/repo" the run's code comes from, when GitHub says. */
    headRepo: string | null;
    /** Reusable workflows the run called. */
    calls: Array<{ path: string; sha: string }>;
}

function toRun(run: z.infer<typeof runSchema>): RunView {
    return {
        id: run.id,
        number: run.run_number,
        attempt: run.run_attempt ?? 1,
        workflow: run.name ?? "",
        path: run.path?.split("@")[0] ?? null,
        subject: (run.head_commit?.message ?? run.display_title ?? "").split("\n")[0] ?? "",
        branch: run.head_branch ?? null,
        sha: run.head_sha,
        pullRequest: run.pull_requests?.[0]?.number ?? null,
        actor: run.actor?.login ?? null,
        event: run.event,
        status: run.status ?? "queued",
        conclusion: run.conclusion ?? null,
        startedAt: run.run_started_at ?? run.created_at,
        finishedAt: run.status === "completed" ? run.updated_at : null,
        headRepo: run.head_repository?.full_name ?? null,
        calls: run.referenced_workflows ?? []
    };
}

export interface RunFilter {
    workflow?: number;
    branch?: string;
    event?: string;
    status?: string;
    actor?: string;
    /** Days, `YYYY-MM-DD`, both included. */
    from?: string;
    to?: string;
    /** The cursor a page handed back. */
    page?: number;
    perPage?: number;
}

export interface RunPage {
    runs: RunView[];
    next: number | null;
}

export async function listRuns(repo: Repo, filter: RunFilter = {}, freshMs = 5_000): Promise<Read<RunPage>> {
    const query = new URLSearchParams({ per_page: String(filter.perPage ?? 30), page: String(filter.page ?? 1) });
    for (const name of ["branch", "event", "status", "actor"] as const) {
        const value = filter[name];
        if (value) query.set(name, value);
    }
    const { from, to } = filter;
    if (from || to) query.set("created", from && to ? `${from}..${to}` : from ? `>=${from}` : `<=${to}`);
    const scope = filter.workflow ? `/actions/workflows/${filter.workflow}` : "/actions";
    return shaped(
        await read(repo, `${scope}/runs?${query}`, freshMs),
        z.object({ workflow_runs: z.array(runSchema) }),
        (body, next) => ({ runs: body.workflow_runs.map(toRun), next })
    );
}

export async function getRun(repo: Repo, runId: number, attempt?: number): Promise<Read<RunView>> {
    const path = `/actions/runs/${runId}${attempt ? `/attempts/${attempt}` : ""}`;
    // An attempt that has been replaced never changes again.
    return shaped(await read(repo, path, attempt ? 60_000 : 4_000), runSchema, toRun);
}

const jobSchema = z.object({
    id: z.number(),
    name: z.string(),
    status: z.string(),
    conclusion: text,
    started_at: text,
    completed_at: text,
    runner_name: text,
    steps: z
        .array(
            z.object({
                number: z.number(),
                name: z.string(),
                status: z.string(),
                conclusion: text,
                started_at: text,
                completed_at: text
            })
        )
        .optional()
});

export interface StepView {
    number: number;
    name: string;
    status: string;
    conclusion: string | null;
    startedAt: string | null;
    completedAt: string | null;
}

export interface JobView {
    id: number;
    name: string;
    status: string;
    conclusion: string | null;
    startedAt: string | null;
    completedAt: string | null;
    runnerName: string | null;
    steps: StepView[];
}

function toJob(job: z.infer<typeof jobSchema>): JobView {
    return {
        id: job.id,
        name: job.name,
        status: job.status,
        conclusion: job.conclusion ?? null,
        startedAt: job.started_at ?? null,
        completedAt: job.completed_at ?? null,
        runnerName: job.runner_name ?? null,
        steps: (job.steps ?? []).map((step) => ({
            number: step.number,
            name: step.name,
            status: step.status,
            conclusion: step.conclusion ?? null,
            startedAt: step.started_at ?? null,
            completedAt: step.completed_at ?? null
        }))
    };
}

export async function getJob(repo: Repo, jobId: number): Promise<Read<JobView>> {
    return shaped(await read(repo, `/actions/jobs/${jobId}`, 5_000), jobSchema, toJob);
}

/** 500 jobs: past that the run is not something a screen can be read from. */
const MAX_JOB_PAGES = 5;

export async function listJobs(repo: Repo, runId: number, attempt?: number): Promise<Read<JobView[]>> {
    const jobs: JobView[] = [];
    let page: number | null = 1;
    let problem: Problem | undefined;
    for (let asked = 0; page !== null && asked < MAX_JOB_PAGES; asked += 1) {
        const answer: Read<{ jobs: JobView[]; next: number | null }> = shaped(
            await read(repo, `/actions/runs/${runId}${attempt ? `/attempts/${attempt}` : ""}/jobs?per_page=100&page=${page}`, 4_000),
            z.object({ jobs: z.array(jobSchema) }),
            (body, next) => ({ next, jobs: body.jobs.map(toJob) })
        );
        if (!answer.data) return { problem: answer.problem as Problem };
        jobs.push(...answer.data.jobs);
        problem ??= answer.problem;
        page = answer.data.next;
    }
    return { data: jobs, problem };
}

export interface WorkflowView {
    id: number;
    name: string;
    path: string;
    active: boolean;
}

export async function listRepoWorkflows(repo: Repo): Promise<Read<WorkflowView[]>> {
    return shaped(
        await read(repo, "/actions/workflows?per_page=100", 60_000),
        z.object({
            workflows: z.array(z.object({ id: z.number(), name: z.string(), path: z.string(), state: z.string() }))
        }),
        (body) => body.workflows.map(({ id, name, path, state }) => ({ id, name, path, active: state === "active" }))
    );
}

/** A workflow file's jobs at a commit, or on the default branch without one.
 *  Only a file directly under `.github/workflows` is ever asked for. */
export async function workflowJobs(repo: Repo, path: string, sha?: string): Promise<WorkflowJobDef[] | null> {
    const text = await workflowFile(repo, path, sha);
    return text === null ? null : parseWorkflowJobs(text);
}

/** A workflow file's text at a commit or branch, or on the default branch. */
export async function workflowFile(repo: Repo, path: string, ref?: string): Promise<string | null> {
    const parts = path.split("/");
    const file = parts[2] ?? "";
    if (parts.length !== 3 || parts[0] !== ".github" || parts[1] !== "workflows" || !/^[\w.-]+\.ya?ml$/.test(file)) {
        return null;
    }
    // A commit's file never changes, so it is held for as long as it is held.
    const answer = await read(
        repo,
        `/contents/.github/workflows/${encodeURIComponent(file)}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`,
        // A commit's file never changes; a branch's does.
        ref && /^[0-9a-f]{40}$/.test(ref) ? Number.POSITIVE_INFINITY : 60_000,
        true
    );
    return typeof answer.data?.data === "string" ? answer.data.data : null;
}

const MAX_CALLED = 20;

/** The run's jobs as a graph. With no readable file every job stands alone. */
export async function graphOfRun(repo: Repo, run: RunView, jobs: readonly JobView[]): Promise<WorkflowGraph> {
    const defs = run.path ? ((await workflowJobs(repo, run.path, run.sha)) ?? []) : [];
    const called = new Map<string, WorkflowJobDef[]>();
    const queue = [...defs];
    for (let index = 0; index < queue.length && called.size < MAX_CALLED; index += 1) {
        const uses = queue[index]?.uses;
        // Only a workflow of this repository at this commit can be read for sure.
        if (!uses?.startsWith("./") || called.has(uses)) continue;
        const inner = await workflowJobs(repo, uses.slice(2), run.sha);
        if (!inner) continue;
        called.set(uses, inner);
        queue.push(...inner);
    }
    return runGraph(defs, jobs, called);
}

/** The most of a log that is ever read from GitHub. */
const MAX_LOG_READ = 50 * 1024 * 1024;

export interface JobLog {
    text: string;
    /** Only the end of it is here. */
    truncated: boolean;
}

/** The end of a finished job's log, which is where it says what went wrong.
 *  GitHub has none to give while the job is still running. */
export async function readJobLog(repo: Repo, jobId: number, keep = 2 * 1024 * 1024): Promise<Read<JobLog>> {
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        const res = await github(repo, `/actions/jobs/${jobId}/logs`, { signal: AbortSignal.timeout(60_000) });
        if (!res.ok) return { problem: res.status === 410 ? "missing" : problemOf(res) };
        const reader = res.body?.getReader();
        let kept = 0;
        while (reader && total < MAX_LOG_READ) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            kept += value.length;
            total += value.length;
            while (chunks.length > 1 && kept - (chunks[0]?.length ?? 0) >= keep) kept -= chunks.shift()?.length ?? 0;
        }
        await reader?.cancel();
    } catch {
        return { problem: "github" };
    }
    const bytes = Buffer.concat(chunks);
    return {
        data: {
            text: cleanLog(bytes.subarray(Math.max(0, bytes.length - keep)).toString("utf8")),
            truncated: total > keep
        }
    };
}
