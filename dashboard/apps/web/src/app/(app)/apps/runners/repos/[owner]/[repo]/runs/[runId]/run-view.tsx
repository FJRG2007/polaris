"use client";

/**
 * One run: its jobs as a graph (or a list on a phone), and the chosen job's
 * steps and log. Asked again while the run is not finished.
 */

import Link from "next/link";
import { JobPanel } from "./job-panel";
import { readPoll } from "@/lib/poll-fetch";
import { useState, useTransition } from "react";
import type { NamespaceKey } from "@/lib/i18n/types";
import type { Read } from "@/lib/runners/actions-api";
import type { RunDetail } from "@/app/(app)/apps/runners/reads";
import { runAction } from "@/app/(app)/apps/runners/run-actions";
import { GraphBoard } from "@/app/(app)/apps/runners/graph-board";
import { useRouter, useSearchParams } from "next/navigation";
import type { RunAction } from "@/lib/runners/run-actions-list";
import { NODE, type PlacedNode } from "@/lib/runners/graph-layout";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, ConfirmDeleteDialog, Skeleton, cn } from "@polaris/ui";
import { elapsed, ProblemNote, RefLinks, StateBadge, StateIcon, stateOf, useLive } from "@/app/(app)/apps/runners/live";

/** The ones that stop or remove something are asked about first. */
const CONFIRMED: readonly RunAction[] = ["cancel", "deleteLogs", "delete"];

export function RunView({ repo, runId }: { repo: string; runId: number }) {
    const t = useTranslations("runners");
    const params = useSearchParams();
    const live = useLive<RunDetail>(
        `run:${repo}:${runId}`,
        (signal) => readPoll<Read<RunDetail>>("/api/runners/run", { repo, run: String(runId) }, signal),
        (data) => (data && data.run.status === "completed" ? null : 5_000)
    );
    const [chosen, setChosen] = useState<number | null>(() => Number(params.get("job")) || null);
    const [list, setList] = useState(false);

    if (!live.data) {
        return live.problem ? <ProblemNote problem={live.problem} /> : <Skeleton className="h-64 w-full" />;
    }
    const { run, jobs, graph, locked } = live.data;
    const byId = new Map(jobs.map((job) => [job.id, job]));
    // The job that failed is what somebody came for; otherwise the first one.
    const job =
        (chosen === null ? null : byId.get(chosen)) ??
        jobs.find((entry) => stateOf(entry.status, entry.conclusion) === "failure") ??
        jobs.find((entry) => entry.status === "in_progress") ??
        jobs[0];

    const jobButton = (id: number) => {
        const entry = byId.get(id);
        if (!entry) return null;
        return (
            <button
                key={id}
                type="button"
                aria-current={job?.id === id}
                onClick={() => setChosen(id)}
                className={cn(
                    "flex w-full min-w-0 items-center gap-2 px-3 text-start text-xs hover:bg-muted",
                    job?.id === id && "bg-muted"
                )}
                style={{ height: NODE.row }}
            >
                <StateIcon state={stateOf(entry.status, entry.conclusion)} />
                <span className="min-w-0 flex-1 truncate" title={entry.name}>
                    {entry.name}
                </span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                    {elapsed(entry.startedAt, entry.completedAt)}
                </span>
            </button>
        );
    };

    const node = (placed: PlacedNode) =>
        placed.jobIds.length === 1 ? (
            <div className="flex flex-1 items-center">{jobButton(placed.jobIds[0] as number)}</div>
        ) : (
            <>
                <span className="truncate px-3 text-sm font-medium" style={{ lineHeight: `${NODE.head}px` }}>
                    {placed.label}
                </span>
                {placed.jobIds.slice(0, NODE.rows).map(jobButton)}
                {placed.jobIds.length > NODE.rows ? (
                    <button type="button" className="px-3 text-start text-xs underline" onClick={() => setList(true)}>
                        {t("view.run.more", { count: placed.jobIds.length - NODE.rows })}
                    </button>
                ) : null}
            </>
        );

    return (
        <div className="flex flex-col gap-4">
            <Link href={`/apps/runners/repos/${repo}`} className="self-start text-xs underline">
                {repo}
            </Link>
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex min-w-0 flex-col gap-1">
                    <h1 className="flex min-w-0 items-center gap-2 text-lg font-medium">
                        <StateBadge state={stateOf(run.status, run.conclusion)} />
                        <span className="truncate" title={run.subject}>
                            {run.subject || run.workflow}
                        </span>
                    </h1>
                    <p className="text-xs text-muted-foreground">
                        {`${run.workflow} #${run.number} - ${run.event} - ${elapsed(run.startedAt, run.finishedAt)}`}
                    </p>
                    <p className="text-xs text-muted-foreground">
                        <RefLinks repo={repo} sha={run.sha} branch={run.branch} pullRequest={run.pullRequest} actor={run.actor} />
                    </p>
                </div>
                <RunButtons repo={repo} runId={runId} detail={live.data} locked={locked} refresh={live.refresh} />
            </div>
            <ProblemNote problem={live.problem} />
            {jobs.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("view.run.noJobs")}</p>
            ) : (
                <>
                    <div className="hidden gap-1 sm:flex">
                        <Button size="sm" variant={list ? "ghost" : "secondary"} aria-pressed={!list} onClick={() => setList(false)}>
                            {t("view.run.graph")}
                        </Button>
                        <Button size="sm" variant={list ? "secondary" : "ghost"} aria-pressed={list} onClick={() => setList(true)}>
                            {t("view.run.list")}
                        </Button>
                    </div>
                    {list ? null : (
                        <div className="hidden sm:block">
                            <GraphBoard graph={graph} renderNode={node} />
                        </div>
                    )}
                    <ul
                        className={cn(
                            "max-h-80 overflow-y-auto rounded-lg border border-border py-1",
                            !list && "sm:hidden"
                        )}
                    >
                        {jobs.map((entry) => (
                            <li key={entry.id}>{jobButton(entry.id)}</li>
                        ))}
                    </ul>
                    {job ? <JobPanel key={job.id} repo={repo} job={job} /> : null}
                </>
            )}
        </div>
    );
}

function RunButtons({
    repo,
    runId,
    detail,
    locked,
    refresh
}: {
    repo: string;
    runId: number;
    detail: RunDetail;
    locked: RunDetail["locked"];
    refresh: () => void;
}) {
    const t = useTranslations("runners");
    const router = useRouter();
    const [pending, startTransition] = useTransition();
    const [asking, setAsking] = useState<RunAction | null>(null);
    const [error, setError] = useState<string | null>(null);
    const done = detail.run.status === "completed";
    const offered: RunAction[] = done
        ? [
              "rerun",
              ...(detail.run.conclusion === "success" ? [] : (["rerunFailed"] as const)),
              "deleteLogs",
              "delete"
          ]
        : ["cancel"];
    const label = (action: RunAction) => t(`view.actions.${action}` as NamespaceKey<"runners">);

    function act(action: RunAction) {
        setError(null);
        startTransition(async () => {
            const result = await runAction({ repo, run: runId, action });
            if (result.error) {
                setError(result.error);
                return;
            }
            setAsking(null);
            if (action === "delete") router.push(`/apps/runners/repos/${repo}`);
            else refresh();
        });
    }

    return (
        <div className="flex flex-col items-start gap-1">
            <div className="flex flex-wrap gap-1">
                {offered.map((action) => (
                    <Button
                        key={action}
                        size="sm"
                        variant="ghost"
                        disabled={pending || locked !== null}
                        onClick={() => {
                            setError(null);
                            if (CONFIRMED.includes(action)) setAsking(action);
                            else act(action);
                        }}
                    >
                        {label(action)}
                    </Button>
                ))}
            </div>
            {locked ? (
                <p className="text-xs text-muted-foreground">
                    {t(`view.locked.${locked}` as NamespaceKey<"runners">)}
                </p>
            ) : null}
            {error && !asking ? <p className="text-xs text-danger">{error}</p> : null}
            {asking ? (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => (open ? undefined : setAsking(null))}
                    name={`#${detail.run.number}`}
                    kind={t("view.actions.kind")}
                    requireTyping={false}
                    title={label(asking)}
                    question={t(`view.confirm.${asking}` as NamespaceKey<"runners">, { number: detail.run.number })}
                    confirmLabel={label(asking)}
                    pendingLabel={label(asking)}
                    pending={pending}
                    error={error}
                    onConfirm={() => act(asking)}
                />
            ) : null}
        </div>
    );
}
