"use client";

/**
 * A job's steps, which GitHub reports as they happen, and its log (see
 * `job-log`).
 */

import { JobLog } from "./job-log";
import { useState, useTransition } from "react";
import { Button } from "@polaris/ui";
import { Annotations } from "./run-extras";
import type { Locked } from "@/app/(app)/apps/runners/reads";
import { rerunJobAction } from "@/app/(app)/apps/runners/manage-actions";
import type { JobView } from "@/lib/runners/actions-api";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { elapsed, StateIcon, stateOf } from "@/app/(app)/apps/runners/live";

export function JobPanel({
    repo,
    job,
    rerun
}: {
    repo: string;
    job: JobView;
    /** Present when this job's run can be run again. */
    rerun?: { locked: Locked; done: () => void };
}) {
    const t = useTranslations("runners");
    const [pending, startTransition] = useTransition();
    const [error, setError] = useState<string | null>(null);
    const again = (debug: boolean) => {
        setError(null);
        startTransition(async () => {
            const result = await rerunJobAction({ repo, job: job.id, debug });
            if (result.error) setError(result.error);
            else rerun?.done();
        });
    };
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
            {rerun ? (
                <div className="flex flex-wrap items-center gap-1">
                    {([false, true] as const).map((debug) => (
                        <Button
                            key={String(debug)}
                            size="sm"
                            variant="ghost"
                            disabled={pending || rerun.locked !== null}
                            title={rerun.locked ? t(`view.locked.${rerun.locked}`) : undefined}
                            onClick={() => again(debug)}
                        >
                            {t(debug ? "view.actions.rerunJobDebug" : "view.actions.rerunJob")}
                        </Button>
                    ))}
                    {error ? <p className="text-xs text-danger">{error}</p> : null}
                </div>
            ) : null}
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
