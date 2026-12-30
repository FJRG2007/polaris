/**
 * The jobs waiting for this pool on one repository.
 *
 * A pool that boots runners at a provider pays for each one, so counting queued
 * runs is not enough here: a run waiting for GitHub's own machines would buy a
 * runner nothing will ever use. The jobs are read, and only those whose
 * `runs-on` this pool serves count.
 */

import { CI_HOSTED_STARVED_MS } from "@polaris/core";
import { servesLabels } from "../runner-labels";
import { runnerApiToken } from "@/lib/github-runners";

const API = "https://api.github.com";
const RUNS_MOST = 20;

export interface JobSighting {
    readonly runnerName: string;
    readonly workflow: string | null;
    readonly jobName: string | null;
    readonly runId: string;
    readonly ref: string | null;
    readonly sha: string | null;
}

export interface RepoJobs {
    /** Jobs queued for one of these labels. */
    readonly queued: number;
    /** Jobs a runner has taken, to be written on the runner's row. */
    readonly taken: readonly JobSighting[];
    /** A job has waited too long for a GitHub-hosted machine. */
    readonly starved: boolean;
}

interface ApiJob {
    status?: string;
    labels?: string[];
    runner_name?: string | null;
    workflow_name?: string | null;
    name?: string;
    run_id?: number;
    head_branch?: string | null;
    head_sha?: string | null;
    created_at?: string;
}

/** Null when GitHub would not say, which is not the same as no work. */
export async function readRepoJobs(owner: string, repo: string, labels: readonly string[]): Promise<RepoJobs | null> {
    try {
        const token = await runnerApiToken(owner, repo);
        const base = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions`;
        const read = async <T>(path: string): Promise<T> => {
            const res = await fetch(`${base}${path}`, {
                headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
                cache: "no-store",
                signal: AbortSignal.timeout(10_000)
            });
            if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
            return (await res.json()) as T;
        };
        const lists = await Promise.all(
            ["queued", "in_progress"].map((status) =>
                read<{ workflow_runs?: Array<{ id: number }> }>(`/runs?status=${status}&per_page=${RUNS_MOST}`)
            )
        );
        const runs = lists.flatMap((list) => list.workflow_runs ?? []).slice(0, RUNS_MOST);
        let queued = 0;
        let starved = false;
        const taken: JobSighting[] = [];
        for (const run of runs) {
            const { jobs = [] } = await read<{ jobs?: ApiJob[] }>(`/runs/${run.id}/jobs?per_page=100`);
            for (const job of jobs) {
                if (job.status === "queued" && job.labels?.length && servesLabels(labels, job.labels)) queued += 1;
                if (
                    job.status === "queued" &&
                    job.labels?.some((label) => label.startsWith("ubuntu-")) &&
                    Date.now() - Date.parse(job.created_at ?? "") >= CI_HOSTED_STARVED_MS
                ) {
                    starved = true;
                }
                if (job.runner_name) taken.push(sighting(job, run.id));
            }
        }
        return { queued, taken, starved };
    } catch {
        return null;
    }
}

function sighting(job: ApiJob, runId: number): JobSighting {
    return {
        runnerName: job.runner_name!,
        workflow: job.workflow_name ?? null,
        jobName: job.name ?? null,
        runId: String(job.run_id ?? runId),
        ref: job.head_branch ?? null,
        sha: job.head_sha ?? null
    };
}
