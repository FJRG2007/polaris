/**
 * What a busy runner is on, asked of GitHub for the moment before the runner's
 * own record says so: the run in progress whose job names that runner. Nothing
 * is stored; the record on the job is filled elsewhere.
 */

import { listJobs, listRuns, type Repo } from "./actions-api";

export interface RunningFacts {
    workflow: string;
    jobName: string;
    runId: string;
    actor: string | null;
    ref: string | null;
    sha: string;
}

/** Runs looked into for one repository: more than its runners can be on at once. */
const MAX_RUNS = 10;

export async function runningFacts(repo: Repo, runners: readonly string[]): Promise<Record<string, RunningFacts>> {
    const wanted = new Set(runners);
    const found: Record<string, RunningFacts> = {};
    if (wanted.size === 0) return found;
    const runs = await listRuns(repo, { status: "in_progress", perPage: MAX_RUNS }, 10_000);
    for (const run of runs.data?.runs ?? []) {
        if (wanted.size === 0) break;
        const jobs = await listJobs(repo, run.id);
        for (const job of jobs.data ?? []) {
            if (job.status !== "in_progress" || !job.runnerName || !wanted.delete(job.runnerName)) continue;
            found[job.runnerName] = {
                workflow: run.workflow,
                jobName: job.name,
                runId: String(run.id),
                actor: run.actor,
                ref: run.pullRequest ? `refs/pull/${run.pullRequest}/head` : run.branch,
                sha: run.sha
            };
        }
    }
    return found;
}
