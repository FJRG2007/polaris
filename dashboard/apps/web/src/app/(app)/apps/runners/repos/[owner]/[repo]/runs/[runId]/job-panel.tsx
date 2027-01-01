"use client";

/**
 * A job's steps, which GitHub reports as they happen, and its log (see
 * `job-log`).
 */

import { JobLog } from "./job-log";
import { Annotations } from "./run-extras";
import type { JobView } from "@/lib/runners/actions-api";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { elapsed, StateIcon, stateOf } from "@/app/(app)/apps/runners/live";

export function JobPanel({ repo, job }: { repo: string; job: JobView }) {
    const t = useTranslations("runners");
    return (
        <section className="flex min-w-0 flex-col gap-3">
            <h2 className="flex min-w-0 items-center gap-2 text-sm font-medium">
                <StateIcon state={stateOf(job.status, job.conclusion)} />
                <span className="truncate" title={job.name}>
                    {job.name}
                </span>
                {job.runnerName ? (
                    <span className="truncate font-mono text-xs text-muted-foreground" title={job.runnerName}>
                        {job.runnerName}
                    </span>
                ) : null}
            </h2>
            {job.steps.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("view.run.noSteps")}</p>
            ) : (
                <ol className="flex flex-col divide-y divide-border rounded-lg border border-border">
                    {job.steps.map((step) => (
                        <li key={step.number} className="flex items-center gap-2 px-3 py-1.5 text-xs">
                            <StateIcon state={stateOf(step.status, step.conclusion)} />
                            <span className="min-w-0 flex-1 break-words">{step.name}</span>
                            <span className="shrink-0 tabular-nums text-muted-foreground">
                                {elapsed(step.startedAt, step.completedAt)}
                            </span>
                        </li>
                    ))}
                </ol>
            )}
            {job.status === "completed" ? <Annotations repo={repo} jobId={job.id} /> : null}
            <JobLog repo={repo} jobId={job.id} running={job.status !== "completed"} />
        </section>
    );
}
