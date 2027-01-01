"use client";

/** What a busy runner is running: repository, workflow and job, the ref and
 *  commit and who started it, and the way to its run. */

import Link from "next/link";
import { RefLinks } from "./live";
import { refName } from "@/lib/runners/run-actions-list";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function JobLine({
    repo,
    job
}: {
    /** "owner/repo", or an owner for an organization runner, which has no run page. */
    repo: string;
    job: {
        workflow: string | null;
        jobName: string | null;
        runId: string | null;
        actor: string | null;
        ref: string | null;
        sha: string | null;
    };
}) {
    const t = useTranslations("runners");
    const own = repo.includes("/");
    const ref = job.ref ? refName(job.ref) : {};
    const what = [job.workflow, job.jobName].filter(Boolean).join(" / ");
    const label = what ? `${repo}: ${what}` : t("status.runningFor", { repo });
    return (
        <div className="flex min-w-0 flex-col text-xs">
            {own && job.runId && /^\d+$/.test(job.runId) ? (
                <Link className="relative z-10 truncate underline" title={label} href={`/apps/runners/repos/${repo}/runs/${job.runId}`}>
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
