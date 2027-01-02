/**
 * What the repository screens ask for again and again, answered by the routes
 * under `/api/runners`. Every one takes a repository by name from the browser,
 * so every one first finds it among the signed-in person's own pools.
 */

import { z } from "zod";
import * as api from "@/lib/runners/actions-api";
import { liveTarget } from "@/lib/runners/live-log-target";
import { readLiveChunk, type Chunk } from "@/lib/runners/live-log";
import { runningFacts, type RunningFacts } from "@/lib/runners/running-facts";
import { requirePermission } from "@/lib/session";
import { machinesRefuseForks } from "@/lib/runners/fork-safety";
import { forkAwaitingApproval, listPendingDeployments, type PendingDeployment, CACHE_SORTS, listCaches, type CacheList, listAnnotations, listArtifacts, waitingFor, type Annotation, type Artifact } from "@/lib/runners/run-extras";
import type { DispatchInput } from "@/lib/runners/dispatch-inputs";
import { dispatchForm } from "@/lib/runners/dispatch-form";
import { readPins } from "@/lib/runners/workflow-pins";
import { mapLimit } from "@/lib/runners/map-limit";
import { listCiRepos } from "@/lib/runners/ci-repos";
import { canWrite, canWriteActions, findServedRepo, listServedRepos } from "@/lib/runners/served-repos";
import { fileGraph, type WorkflowGraph } from "@/lib/runners/workflow-graph";

export const repoKey = z.string().max(140).regex(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/);
const id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const optional = <T extends z.ZodTypeAny>(schema: T) => z.preprocess((value) => value || undefined, schema.optional());

export const runsQuery = z.object({
    repo: repoKey,
    workflow: optional(id),
    branch: optional(z.string().max(255)),
    event: optional(z.string().max(40).regex(/^[a-z_]+$/)),
    status: optional(
        z.enum(["queued", "in_progress", "success", "failure", "cancelled", "skipped", "waiting", "action_required"])
    ),
    actor: optional(z.string().max(45).regex(/^[A-Za-z0-9-]+(\[bot\])?$/)),
    from: optional(z.string().date()),
    to: optional(z.string().date()),
    page: optional(z.coerce.number().int().min(1).max(1000))
});
export const runQuery = z.object({
    repo: repoKey,
    run: id,
    attempt: optional(z.coerce.number().int().min(1).max(1000))
});
export const jobQuery = z.object({ repo: repoKey, job: id });
export const repoQuery = z.object({ repo: repoKey });
/** A place in a live log: which file, and how many bytes into it. Never a name. */
export const liveQuery = z
    .object({
        repo: repoKey,
        job: id,
        file: z.coerce.number().int().min(0).max(9999).optional(),
        offset: z.coerce.number().int().min(0).max(2 ** 31).optional()
    })
    .refine((query) => (query.file === undefined) === (query.offset === undefined));
export const graphQuery = z.object({ repo: repoKey, path: z.string().max(200) });

async function served(key: string) {
    const user = await requirePermission("system.manage");
    return { user, repo: await findServedRepo(user.id, key) };
}

export async function readRuns({ repo: key, ...filter }: z.infer<typeof runsQuery>): Promise<api.Read<api.RunPage>> {
    const { repo } = await served(key);
    return repo ? api.listRuns(repo, filter) : { problem: "missing" };
}

export const allRunsQuery = runsQuery.omit({ workflow: true }).extend({ repo: optional(repoKey) });

export interface AllRuns {
    runs: Array<api.RunView & { repo: string }>;
    next: number | null;
}

/** A page of every served repository's runs, or of the one asked for. */
export async function readAllRuns({ repo: only, ...filter }: z.infer<typeof allRunsQuery>): Promise<api.Read<AllRuns>> {
    const user = await requirePermission("system.manage");
    const repos = (await listServedRepos(user.id)).flatMap((entry) =>
        entry.repo && (!only || entry.key === only) ? [{ key: entry.key, owner: entry.owner, repo: entry.repo }] : []
    );
    const answers = await mapLimit(repos, 5, async (repo) => ({
        repo: repo.key,
        answer: await api.listRuns(repo, { ...filter, perPage: only ? 30 : 10 }, 25_000)
    }));
    const runs = answers
        .flatMap(({ repo, answer }) => (answer.data?.runs ?? []).map((run) => ({ ...run, repo })))
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    const problem = answers.find((entry) => entry.answer.problem)?.answer.problem;
    if (problem && !answers.some((entry) => entry.answer.data)) return { problem };
    const more = answers.some((entry) => entry.answer.data?.next);
    return { data: { runs, next: more ? (filter.page ?? 1) + 1 : null }, problem };
}

/** Why the buttons of a run are off, or null when they are on. */
export type Locked = "permission" | "notCi" | null;

export interface RunDetail {
    run: api.RunView;
    jobs: api.JobView[];
    graph: WorkflowGraph;
    locked: Locked;
    /** The newest attempt's number; `run` may be an earlier one. */
    latestAttempt: number;
    /** The run number holding this one's concurrency slot, when it can be known. */
    waitingFor: number | null;
    /** A fork's run waiting to be approved. */
    fork: { from: string; machinesWouldRun: boolean } | null;
    /** Deployments waiting for a review. */
    deployments: PendingDeployment[];
    deploymentsLocked: Locked | "deployments";
}

export async function readRun(input: z.infer<typeof runQuery>): Promise<api.Read<RunDetail>> {
    const { user, repo } = await served(input.repo);
    if (!repo) return { problem: "missing" };
    // Asked beside the run rather than after it, unless an earlier attempt may be wanted.
    const newest = input.attempt ? null : api.listJobs(repo, input.run);
    const latest = await api.getRun(repo, input.run);
    if (!latest.data) return { problem: latest.problem };
    const earlier = input.attempt && input.attempt < latest.data.attempt ? input.attempt : undefined;
    const [run, jobs] = await Promise.all([
        earlier ? api.getRun(repo, input.run, earlier) : latest,
        newest ?? api.listJobs(repo, input.run, earlier)
    ]);
    if (!run.data) return { problem: run.problem };
    if (!jobs.data) return { problem: jobs.problem };
    const [graph, locked] = await Promise.all([
        api.graphOfRun(repo, run.data, jobs.data),
        lockOf(user.id, repo.owner, input.repo)
    ]);
    const latestAttempt = latest.data.attempt;
    const waiting = run.data.status === "pending" ? await heldBy(repo, run.data) : null;
    const from = earlier ? null : forkAwaitingApproval(repo, run.data);
    const fork = from ? { from, machinesWouldRun: !(await machinesRefuseForks(repo.owner, repo.repo)) } : null;
    const pending =
        !earlier && run.data.status === "waiting" ? await listPendingDeployments(repo, input.run) : { data: [] };
    const deployments = pending.data ?? [];
    const deploymentsLocked =
        locked ?? (deployments.length && !(await canWrite(repo.owner, "deployments")) ? "deployments" : null);
    return {
        data: {
            run: run.data,
            jobs: jobs.data,
            graph,
            locked,
            latestAttempt,
            waitingFor: waiting,
            fork,
            deployments,
            deploymentsLocked
        },
        problem: run.problem ?? jobs.problem
    };
}

export type PinnableWorkflow = api.WorkflowView & { pinned: boolean };

export async function readWorkflows({ repo: key }: z.infer<typeof repoQuery>): Promise<api.Read<PinnableWorkflow[]>> {
    const { user, repo } = await served(key);
    if (!repo) return { problem: "missing" };
    const [answer, pins] = await Promise.all([api.listRepoWorkflows(repo), readPins(user.id)]);
    if (!answer.data) return { problem: answer.problem };
    const data = answer.data.map((entry) => ({ ...entry, pinned: pins.includes(`${key}#${entry.id}`) }));
    return { data: data.sort((a, b) => Number(b.pinned) - Number(a.pinned)), problem: answer.problem };
}

/** Whether the buttons that write to this repository are on, and why not. */
export async function readAccess({ repo: key }: z.infer<typeof repoQuery>): Promise<api.Read<{ locked: Locked }>> {
    const { user, repo } = await served(key);
    if (!repo) return { problem: "missing" };
    return { data: { locked: await lockOf(user.id, repo.owner, key) } };
}

async function lockOf(userId: string, owner: string, key: string): Promise<Locked> {
    const [writable, ci] = await Promise.all([canWriteActions(owner), listCiRepos(userId)]);
    return !ci.some((entry) => entry.key === key) ? "notCi" : writable ? null : "permission";
}

export async function readWorkflowGraph(input: z.infer<typeof graphQuery>): Promise<api.Read<WorkflowGraph>> {
    const { repo } = await served(input.repo);
    const defs = repo ? await api.workflowJobs(repo, input.path) : null;
    return defs ? { data: fileGraph(defs) } : { problem: "missing" };
}

export async function readLog(input: z.infer<typeof jobQuery>, keep?: number): Promise<api.Read<api.JobLog>> {
    const { repo } = await served(input.repo);
    return repo ? api.readJobLog(repo, input.job, keep) : { problem: "missing" };
}

async function heldBy(repo: api.Repo, run: api.RunView): Promise<number | null> {
    const running = await api.listRuns(repo, { status: "in_progress", perPage: 100 });
    return waitingFor(repo, run, running.data?.runs.filter((other) => other.path === run.path) ?? []);
}

export async function readAnnotations(input: z.infer<typeof jobQuery>): Promise<api.Read<Annotation[]>> {
    const { repo } = await served(input.repo);
    return repo ? listAnnotations(repo, input.job) : { problem: "missing" };
}

export async function readArtifacts(input: z.infer<typeof runQuery>): Promise<api.Read<Artifact[]>> {
    const { repo } = await served(input.repo);
    return repo ? listArtifacts(repo, input.run) : { problem: "missing" };
}

export const dispatchQuery = z.object({ repo: repoKey, workflow: id, ref: optional(z.string().max(255)) });

export interface DispatchForm {
    ref: string;
    branches: string[];
    /** Null when the file at this branch cannot be run by hand. */
    inputs: DispatchInput[] | null;
    environments: string[] | null;
}

export async function readDispatchForm(input: z.infer<typeof dispatchQuery>): Promise<api.Read<DispatchForm>> {
    const { repo } = await served(input.repo);
    return repo ? dispatchForm(repo, input.workflow, input.ref) : { problem: "missing" };
}

export async function readWorkflowFile(input: z.infer<typeof graphQuery>): Promise<api.Read<string>> {
    const { repo } = await served(input.repo);
    const text = repo ? await api.workflowFile(repo, input.path) : null;
    return text === null ? { problem: "missing" } : { data: text };
}

export const cachesQuery = z.object({
    repo: repoKey,
    sort: z.enum(CACHE_SORTS),
    direction: z.enum(["asc", "desc"]),
    page: optional(z.coerce.number().int().min(1).max(1000))
});

export async function readCaches(input: z.infer<typeof cachesQuery>): Promise<api.Read<CacheList>> {
    const { repo } = await served(input.repo);
    return repo ? listCaches(repo, input.sort, input.direction, input.page) : { problem: "missing" };
}

/** `github`: nothing of the owner's to read. `remote`: on a registered server. */
export type LiveLog = ({ state: "live" } & Chunk) | { state: "github" | "remote" };

export async function readLiveLog({ repo: key, job: jobId, file, offset }: z.infer<typeof liveQuery>): Promise<api.Read<LiveLog>> {
    const { user, repo } = await served(key);
    if (!repo) return { problem: "missing" };
    const job = await api.getJob(repo, jobId);
    if (!job.data) return { problem: job.problem };
    if (job.data.status === "completed" || !job.data.runnerName) return { data: { state: "github" } };
    const target = await liveTarget(user.id, repo.owner, repo.repo, job.data.runnerName);
    if (target.state !== "local") return { data: { state: target.state } };
    const cursor = file === undefined || offset === undefined ? null : { file, offset };
    try {
        return { data: { state: "live", ...(await readLiveChunk(target.container, cursor)) } };
    } catch (caught) {
        console.error("polaris: a runner's live log could not be read:", caught);
        return { problem: "missing" };
    }
}

/** What the busy runners of one repository are on, by runner name. */
export async function readRunning({ repo: key }: z.infer<typeof repoQuery>): Promise<api.Read<Record<string, RunningFacts>>> {
    const { repo } = await served(key);
    if (!repo) return { problem: "missing" };
    return {
        data: await runningFacts(
            repo,
            repo.running.map((job) => job.name)
        )
    };
}
