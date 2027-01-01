/**
 * Watching both sides of the repositories that chose to move between them:
 * whether GitHub's machines are serving jobs, and whether jobs are stuck waiting
 * for runners that are down.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { readGithubStatusFeed } from "./github-status";
import { onGithubTrouble, onRunStranded } from "./notices";
import { actionsHealth, holdActionsHealth, restoreActionsHealth } from "./actions-health";
import { github, listCiRepos, optedInRepos, type CiRepo } from "./ci-repos";
import {
    CI_LABEL,
    observeActions,
    strandedRun,
    unservedByGithub,
    UNSERVED_AFTER_MS,
    type QueuedJob
} from "@polaris/core";

const WATCH_EVERY_MS = 60 * 1000;
/** Old runs looked into per repository and pass: one stuck run is evidence. */
const MAX_RUNS = 3;
/** How long a cancelled run may take to finish before it is left alone. */
const MOVE_WINDOW_MS = 60 * 60 * 1000;

const runSchema = z.object({
    id: z.number().int().positive(),
    run_attempt: z.number().int().positive().default(1),
    created_at: z.string(),
    status: z.string(),
    conclusion: z.string().nullable().default(null)
});
const runsSchema = z.object({ workflow_runs: z.array(runSchema).max(100) });
const jobsSchema = z.object({
    total_count: z.number().int(),
    jobs: z
        .array(
            z.object({
                name: z.string(),
                status: z.string(),
                conclusion: z.string().nullable().default(null),
                labels: z.array(z.string()).default([]),
                created_at: z.string()
            })
        )
        .max(100)
});

type Run = z.infer<typeof runSchema>;

async function read<T>(repo: CiRepo, path: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>): Promise<T | null> {
    try {
        const res = await github(repo, path);
        if (!res.ok) return null;
        const parsed = schema.safeParse(await res.json());
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** The oldest unfinished runs that have waited long enough to mean something. */
async function oldRuns(repo: CiRepo, now: number): Promise<Run[]> {
    const pages = await Promise.all(
        ["queued", "in_progress"].map((status) => read(repo, `/actions/runs?status=${status}&per_page=50`, runsSchema))
    );
    return pages
        .flatMap((page) => page?.workflow_runs ?? [])
        .filter((run) => now - Date.parse(run.created_at) >= UNSERVED_AFTER_MS)
        .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
        .slice(0, MAX_RUNS);
}

/** A run's jobs, or null when not all of them could be seen. */
async function jobsOf(repo: CiRepo, runId: number): Promise<QueuedJob[] | null> {
    const body = await read(repo, `/actions/runs/${runId}/jobs?per_page=100`, jobsSchema);
    if (!body || body.total_count > body.jobs.length) return null;
    return body.jobs.map((job) => ({ ...job, createdAt: Date.parse(job.created_at) }));
}

async function ownersOf(repoKey: string): Promise<string[]> {
    const targets = await prisma.runnerPoolTarget.findMany({
        where: { key: repoKey },
        select: { pool: { select: { ownerId: true } } }
    });
    return [...new Set(targets.map((target) => target.pool.ownerId))];
}

/** True for the one caller that gets to do this to this run. */
async function claim(repoKey: string, run: Run, kind: string): Promise<boolean> {
    const made = await prisma.runnerNotice.createMany({
        data: [{ repoKey, runId: BigInt(run.id), attempt: run.run_attempt, kind }],
        skipDuplicates: true
    });
    return made.count > 0;
}

/** Run again the runs cancelled for being stuck, once GitHub has closed them. */
async function finishMoves(repo: CiRepo, now: number): Promise<void> {
    const rows = await prisma.runnerNotice.findMany({
        where: { repoKey: repo.key, kind: { in: ["moving", "moved"] }, createdAt: { gt: new Date(now - MOVE_WINDOW_MS) } },
        select: { runId: true, attempt: true, kind: true }
    });
    const done = new Set(rows.filter((row) => row.kind === "moved").map((row) => `${row.runId}:${row.attempt}`));
    for (const row of rows) {
        if (row.kind !== "moving" || done.has(`${row.runId}:${row.attempt}`)) continue;
        const run = await read(repo, `/actions/runs/${row.runId}`, runSchema);
        // Somebody else may have run it again meanwhile.
        if (!run || run.status !== "completed" || run.run_attempt !== row.attempt) continue;
        if (run.conclusion !== "cancelled" || !(await claim(repo.key, run, "moved"))) continue;
        const res = await github(repo, `/actions/runs/${run.id}/rerun`, { method: "POST" });
        if (!res.ok) await onRunStranded({ repoKey: repo.key, runId: run.id }, await ownersOf(repo.key));
    }
}

/** What to do about jobs waiting for a repository's runners while they are
 *  down. */
async function rescue(repo: CiRepo, now: number): Promise<void> {
    for (const run of await oldRuns(repo, now)) {
        const jobs = await jobsOf(repo, run.id);
        if (!jobs) continue;
        const ours = jobs.flatMap((job) => job.labels).filter((label) => CI_LABEL.test(label));
        const verdict = strandedRun(jobs, ours, now);
        if (!verdict || !(await claim(repo.key, run, "stranded"))) continue;
        // Moving to GitHub helps only while GitHub's machines are serving.
        if (verdict === "move" && run.run_attempt === 1 && actionsHealth(repo.key).level === "ok" && (await claim(repo.key, run, "moving"))) {
            const res = await github(repo, `/actions/runs/${run.id}/cancel`, { method: "POST" });
            if (res.ok) continue;
        }
        await onRunStranded({ repoKey: repo.key, runId: run.id }, await ownersOf(repo.key));
    }
}

async function watch(repo: CiRepo, feed: Awaited<ReturnType<typeof readGithubStatusFeed>>, now: number): Promise<void> {
    let unserved = false;
    for (const run of await oldRuns(repo, now)) {
        const jobs = await jobsOf(repo, run.id);
        if (jobs && unservedByGithub(jobs, now)) {
            unserved = true;
            break;
        }
    }
    const held = actionsHealth(repo.key);
    const next = observeActions(held, { feed: feed?.level ?? null, unserved }, now);
    await holdActionsHealth(repo.key, next);
    if (held.level === "ok" && next.level !== "ok") {
        // One per incident: the status page's own stamp, or the day.
        const incident = feed && feed.level !== "ok" ? feed.changedAt : Math.floor(now / 86_400_000);
        await onGithubTrouble(repo.key, incident, await ownersOf(repo.key));
    }
    await finishMoves(repo, now);
    if (!repo.up) await rescue(repo, now);
}

let watchedAt = 0;

export async function watchOutages(now = Date.now()): Promise<void> {
    if (now - watchedAt < WATCH_EVERY_MS) return;
    watchedAt = now;
    const opted = optedInRepos();
    if (opted.size === 0) return;
    await restoreActionsHealth();
    const feed = await readGithubStatusFeed();
    for (const repo of await listCiRepos()) {
        if (!opted.has(repo.key)) continue;
        await watch(repo, feed, now).catch((error) => console.error("polaris: could not watch a repository:", error));
    }
}
