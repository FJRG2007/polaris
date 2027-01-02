/**
 * What finished, kept so the insight screens never crawl GitHub.
 *
 * A run attempt and its jobs become one compact row each, filled by the webhooks
 * and, the first time a repository's insight is opened, by reading its recent
 * runs once in the background. Every write is an upsert on GitHub's own ids, so
 * a redelivered webhook or a second backfill changes nothing. Every string in a
 * row is somebody else's text.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { github, type CiRepo } from "./ci-repos";

type Repo = Pick<CiRepo, "owner" | "repo">;

const DAY_MS = 24 * 60 * 60 * 1000;

const days = (value: string | undefined, fallback: number) => {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

/** How long runs and jobs are kept. */
export const HISTORY_DAYS = days(process.env.POLARIS_RUNNER_HISTORY_DAYS, 180);
/** Test cases are by far the most rows, so they are kept less long. */
export const TEST_DAYS = days(process.env.POLARIS_RUNNER_TEST_DAYS, 30);

const text = (max: number) =>
    z
        .string()
        .nullish()
        .transform((value) => (value ?? "").slice(0, max));
const when = z.string().datetime({ offset: true }).nullish();
const githubId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const runSchema = z.object({
    id: githubId,
    run_attempt: z.number().int().positive().optional(),
    name: text(200),
    head_branch: text(255),
    head_sha: z.string().max(64),
    event: z.string().max(40),
    status: text(40),
    conclusion: text(40),
    actor: z.object({ login: z.string().max(100) }).nullish(),
    head_repository: z.object({ full_name: z.string() }).nullish(),
    created_at: z.string().datetime({ offset: true }),
    run_started_at: when,
    updated_at: z.string().datetime({ offset: true })
});

export const jobSchema = z.object({
    id: githubId,
    run_id: githubId,
    run_attempt: z.number().int().positive().optional(),
    workflow_name: text(200),
    name: text(200),
    conclusion: text(40),
    status: text(40),
    labels: z.array(z.string()).optional(),
    runner_name: text(200),
    runner_group_name: text(200),
    created_at: when,
    started_at: when,
    completed_at: when
});

export type HistoryRun = z.infer<typeof runSchema>;
export type HistoryJob = z.infer<typeof jobSchema>;

export function conclusionOf(value: string): string {
    return value === "timed_out" || value === "startup_failure" ? "failure" : value || "neutral";
}

/** Whether a job ran on a machine of the operator's rather than GitHub's. */
export function ownMachine(job: Pick<HistoryJob, "labels" | "runner_name" | "runner_group_name">): boolean {
    if (job.labels?.includes("self-hosted")) return true;
    if (!job.runner_name || job.runner_group_name === "GitHub Actions") return false;
    return !job.runner_name.startsWith("GitHub Actions");
}

const span = (from: Date, to: Date) => Math.min(2 ** 31 - 1, Math.max(0, to.getTime() - from.getTime()));

interface RunRow {
    workflow: string;
    branch: string;
    sha: string;
    event: string;
    actor: string | null;
    conclusion: string;
    queuedAt: Date;
    startedAt: Date;
    endedAt: Date;
}

async function saveRun(repoKey: string, runId: number, attempt: number, row: RunRow): Promise<void> {
    const data = {
        ...row,
        durationMs: span(row.startedAt, row.endedAt),
        day: row.startedAt.toISOString().slice(0, 10)
    };
    await prisma.runnerHistoryRun.upsert({
        where: { repoKey_runId_attempt: { repoKey, runId: BigInt(runId), attempt } },
        create: { repoKey, runId: BigInt(runId), attempt, ...data },
        update: data
    });
}

function runRow(run: HistoryRun): RunRow {
    const startedAt = new Date(run.run_started_at ?? run.created_at);
    return {
        workflow: run.name,
        branch: run.head_branch,
        sha: run.head_sha,
        event: run.event,
        actor: run.actor?.login ?? null,
        conclusion: conclusionOf(run.conclusion),
        // A re-run is queued when it is asked for, not when the first one was.
        queuedAt: (run.run_attempt ?? 1) > 1 ? startedAt : new Date(run.created_at),
        startedAt,
        endedAt: new Date(run.updated_at)
    };
}

export async function recordRun(repoKey: string, run: HistoryRun): Promise<void> {
    await saveRun(repoKey, run.id, run.run_attempt ?? 1, runRow(run));
}

export async function recordJob(repoKey: string, job: HistoryJob): Promise<void> {
    if (job.status !== "completed" || !job.completed_at) return;
    const endedAt = new Date(job.completed_at);
    const startedAt = new Date(job.started_at ?? job.completed_at);
    const queuedAt = new Date(job.created_at ?? job.started_at ?? job.completed_at);
    const data = {
        runId: BigInt(job.run_id),
        attempt: job.run_attempt ?? 1,
        workflow: job.workflow_name,
        name: job.name,
        conclusion: conclusionOf(job.conclusion),
        own: ownMachine(job),
        queuedAt,
        startedAt,
        endedAt,
        durationMs: span(startedAt, endedAt),
        waitMs: span(queuedAt, startedAt)
    };
    await prisma.runnerHistoryJob.upsert({
        where: { repoKey_jobId: { repoKey, jobId: BigInt(job.id) } },
        create: { repoKey, jobId: BigInt(job.id), ...data },
        update: data
    });
}

/** The people whose pools serve a repository: who may see it, and who hears of it. */
export async function servingOwners(repoKey: string): Promise<string[]> {
    const targets = await prisma.runnerPoolTarget.findMany({
        where: { key: repoKey, kind: "repo" },
        select: { pool: { select: { ownerId: true } } }
    });
    return [...new Set(targets.map((target) => target.pool.ownerId))];
}

let prunedAt = 0;

export async function pruneHistory(now = Date.now()): Promise<void> {
    if (now - prunedAt < DAY_MS) return;
    prunedAt = now;
    const old = new Date(now - HISTORY_DAYS * DAY_MS);
    const oldTests = new Date(now - TEST_DAYS * DAY_MS);
    await prisma.runnerHistoryRun.deleteMany({ where: { endedAt: { lt: old } } });
    await prisma.runnerHistoryJob.deleteMany({ where: { endedAt: { lt: old } } });
    await prisma.runnerNotice.deleteMany({ where: { createdAt: { lt: old } } });
    await prisma.runnerTestScan.deleteMany({ where: { ranAt: { lt: oldTests } } });
    await prisma.runnerTestCase.deleteMany({ where: { ranAt: { lt: oldTests } } });
}

const BACKFILL_DAYS = 90;
const BACKFILL_PAGES = 4;
/** What of GitHub's hourly allowance is left to the runners themselves. */
const RATE_FLOOR = 1000;
/** An unfinished backfill this old was cut off, and is taken up again. */
const BACKFILL_STALE_MS = 10 * 60 * 1000;

async function ask(repo: Repo, path: string): Promise<{ body: unknown; spent: boolean }> {
    const res = await github(repo, path);
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const left = res.headers.get("x-ratelimit-remaining");
    return { body: await res.json(), spent: left !== null && Number(left) < RATE_FLOOR };
}

/** Keep one listed run with its jobs. Answers whether the allowance is spent. */
async function backfillRun(repo: Repo, repoKey: string, run: HistoryRun): Promise<boolean> {
    const attempt = run.run_attempt ?? 1;
    // The run's row is written after its jobs, so one that exists is complete.
    const held = await prisma.runnerHistoryRun.count({ where: { repoKey, runId: BigInt(run.id), attempt } });
    if (held > 0) return false;
    const { body, spent } = await ask(repo, `/actions/runs/${run.id}/jobs?filter=all&per_page=100`);
    const jobs = z.object({ jobs: z.array(jobSchema) }).parse(body).jobs;
    for (const job of jobs) await recordJob(repoKey, job);

    for (let earlier = 1; earlier < attempt; earlier += 1) {
        const own = jobs.filter((job) => (job.run_attempt ?? 1) === earlier && job.completed_at);
        if (own.length === 0) continue;
        const times = (pick: (job: HistoryJob) => string | null | undefined) =>
            own.map((job) => Date.parse(pick(job) ?? (job.completed_at as string)));
        const ends = own.map((job) => conclusionOf(job.conclusion));
        await saveRun(repoKey, run.id, earlier, {
            ...runRow(run),
            conclusion: ends.includes("failure") ? "failure" : ends.includes("cancelled") ? "cancelled" : "success",
            queuedAt: new Date(Math.min(...times((job) => job.created_at))),
            startedAt: new Date(Math.min(...times((job) => job.started_at))),
            endedAt: new Date(Math.max(...times((job) => job.completed_at)))
        });
    }
    await recordRun(repoKey, run);
    return spent;
}

async function backfill(repo: Repo, repoKey: string): Promise<void> {
    const since = new Date(Date.now() - BACKFILL_DAYS * DAY_MS).toISOString().slice(0, 10);
    for (let page = 1; page <= BACKFILL_PAGES; page += 1) {
        const listed = await ask(repo, `/actions/runs?status=completed&created=%3E%3D${since}&per_page=50&page=${page}`);
        const runs = z.object({ workflow_runs: z.array(runSchema) }).parse(listed.body).workflow_runs;
        let spent = listed.spent;
        for (const run of runs) {
            if (spent) break;
            spent = await backfillRun(repo, repoKey, run);
        }
        // Left unfinished, so a later visit takes it up once the allowance is back.
        if (spent) return;
        if (runs.length < 50) break;
    }
    await prisma.runnerHistoryState.update({ where: { repoKey }, data: { doneAt: new Date() } });
}

/** Take the backfill of a repository, if nobody has. */
async function claimBackfill(repoKey: string, now: Date): Promise<boolean> {
    const created = await prisma.runnerHistoryState.createMany({
        data: [{ repoKey, startedAt: now }],
        skipDuplicates: true
    });
    if (created.count > 0) return true;
    const taken = await prisma.runnerHistoryState.updateMany({
        where: { repoKey, doneAt: null, startedAt: { lt: new Date(now.getTime() - BACKFILL_STALE_MS) } },
        data: { startedAt: now }
    });
    return taken.count > 0;
}

/** Start reading a repository's past runs if they never were, without waiting
 *  for it. Answers whether they are still being read. */
export async function ensureBackfill(repo: Repo, now = new Date()): Promise<boolean> {
    const repoKey = `${repo.owner}/${repo.repo}`;
    if (await claimBackfill(repoKey, now)) {
        void backfill(repo, repoKey).catch((error: unknown) => {
            console.error("polaris: a repository's past runs could not be read:", error);
        });
    }
    const state = await prisma.runnerHistoryState.findUnique({ where: { repoKey }, select: { doneAt: true } });
    return !state?.doneAt;
}
