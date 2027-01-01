"use client";

/**
 * What a busy runner is running: repository, workflow and job, the ref and
 * commit and who started it, and the way to its run. The runner's record says
 * it; until it does, GitHub is asked which job names this runner.
 */

import Link from "next/link";
import { RefLinks, useLive } from "./live";
import { readPoll } from "@/lib/poll-fetch";
import type { Read } from "@/lib/runners/actions-api";
import { refName } from "@/lib/runners/run-actions-list";
import type { RunningFacts } from "@/lib/runners/running-facts";
import { useTranslations } from "@/components/i18n/i18n-provider";

interface Job {
    name: string;
    workflow: string | null;
    jobName: string | null;
    runId: string | null;
    actor: string | null;
    ref: string | null;
    sha: string | null;
}

export function JobLine({
    repo,
    job
}: {
    /** "owner/repo", or an owner for an organization runner, which has no run page. */
    repo: string;
    job: Job;
}) {
    return job.runId || !repo.includes("/") ? <Line repo={repo} job={job} /> : <Asked repo={repo} job={job} />;
}

function Asked({ repo, job }: { repo: string; job: Job }) {
    const live = useLive<Record<string, RunningFacts>>(
        `running:${repo}`,
        (signal) => readPoll<Read<Record<string, RunningFacts>>>("/api/runners/running", { repo }, signal),
        (data) => (data?.[job.name] ? null : 10_000)
    );
    return <Line repo={repo} job={{ ...job, ...live.data?.[job.name] }} />;
}

function Line({ repo, job }: { repo: string; job: Job }) {
    const t = useTranslations("runners");
    const own = repo.includes("/");
    const ref = job.ref ? refName(job.ref) : {};
    const what = [job.workflow, job.jobName].filter(Boolean).join(" / ");
    const label = what ? `${repo}: ${what}` : t("status.runningFor", { repo });
    return (
        <div className="flex min-w-0 flex-col text-xs">
            {own && job.runId && /^\d+$/.test(job.runId) ? (
                <Link
                    className="relative z-10 truncate underline"
                    title={label}
                    href={`/apps/runners/repos/${repo}/runs/${job.runId}`}
                >
                    {label}
                </Link>
            ) : (
                <span className="truncate" title={label}>
                    {label}
                </span>
            )}
            {own ? (
                <span className="relative z-10 text-muted-foreground">
                    <RefLinks
                        repo={repo}
                        sha={job.sha}
                        branch={ref.branch}
                        pullRequest={ref.pullRequest}
                        actor={job.actor}
                    />
                </span>
            ) : null}
        </div>
    );
}
