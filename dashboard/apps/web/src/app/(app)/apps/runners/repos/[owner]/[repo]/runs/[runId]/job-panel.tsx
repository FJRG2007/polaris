"use client";

/**
 * A job's steps, which GitHub reports as they happen, and its log, which GitHub
 * only hands over once the job has ended. The screen says so rather than showing
 * something else in its place.
 */

import { useState } from "react";
import { Download } from "lucide-react";
import { readPoll } from "@/lib/poll-fetch";
import { matchingLines } from "@/lib/runners/log-text";
import { Button, CopyButton, Input, Skeleton } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { JobLog, JobView, Read } from "@/lib/runners/actions-api";
import { elapsed, ProblemNote, StateIcon, stateOf, useLive } from "@/app/(app)/apps/runners/live";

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
            {job.status === "completed" ? (
                <Log repo={repo} jobId={job.id} />
            ) : (
                <p className="rounded-md border border-border px-3 py-2 text-xs text-muted-foreground">
                    {t("view.log.waiting")}
                </p>
            )}
        </section>
    );
}

function Log({ repo, jobId }: { repo: string; jobId: number }) {
    const t = useTranslations("runners");
    const [query, setQuery] = useState("");
    const target = { repo, job: String(jobId) };
    const log = useLive<JobLog>(
        `log:${repo}:${jobId}`,
        (signal) => readPoll<Read<JobLog>>("/api/runners/job-log", target, signal),
        () => null
    );

    if (!log.data) {
        return log.problem ? (
            <div className="flex flex-col items-start gap-2">
                <ProblemNote problem={log.problem} />
                <Button size="sm" variant="ghost" onClick={log.refresh}>
                    {t("status.retry")}
                </Button>
            </div>
        ) : (
            <Skeleton className="h-64 w-full" />
        );
    }
    const shown = matchingLines(log.data.text, query);

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
                <Input
                    type="search"
                    className="w-56"
                    aria-label={t("view.log.search")}
                    placeholder={t("view.log.search")}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                />
                {query.trim() ? (
                    <span className="text-xs text-muted-foreground">{t("view.log.matches", { count: shown.count })}</span>
                ) : null}
                <span className="ms-auto flex items-center gap-2">
                    <CopyButton value={log.data.text} label={t("view.log.title")} />
                    <Button asChild size="sm" variant="ghost">
                        <a href={`/api/runners/job-log/download?${new URLSearchParams(target)}`} download>
                            <Download className="size-4" /> {t("view.log.download")}
                        </a>
                    </Button>
                </span>
            </div>
            {log.data.truncated ? <p className="text-xs text-muted-foreground">{t("view.log.truncated")}</p> : null}
            <pre
                tabIndex={0}
                aria-label={t("view.log.title")}
                className="max-h-[32rem] overflow-auto rounded-lg border border-border bg-muted/30 p-3 font-mono text-xs"
            >
                {shown.text}
            </pre>
        </div>
    );
}
