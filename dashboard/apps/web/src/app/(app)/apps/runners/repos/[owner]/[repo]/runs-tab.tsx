"use client";

/**
 * A repository's workflow runs, newest first, a page at a time as the end comes
 * into view. The filters are GitHub's own, and they live in the address.
 */

import Link from "next/link";
import { readPoll } from "@/lib/poll-fetch";
import { useSearchParams } from "next/navigation";
import type { NamespaceKey } from "@/lib/i18n/types";
import { Input, Select, Skeleton } from "@polaris/ui";
import { useDisplayFormat } from "@/components/display-format";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { elapsed, ProblemNote, RefLinks, StateIcon, stateOf, useLive } from "@/app/(app)/apps/runners/live";
import type { Problem, Read, RunPage, RunView, WorkflowView } from "@/lib/runners/actions-api";

const STATUSES = ["queued", "in_progress", "success", "failure", "cancelled", "skipped"] as const;
const STATUS_STATE = ["queued", "running", "success", "failure", "canceled", "skipped"] as const;
const EVENTS = ["push", "pull_request", "workflow_dispatch", "schedule", "release", "merge_group"] as const;
const FILTERS = ["workflow", "branch", "event", "status"] as const;

type Filters = Record<(typeof FILTERS)[number], string>;

export function RunsTab({ repo }: { repo: string }) {
    const t = useTranslations("runners");
    const params = useSearchParams();
    const [filters, setFilters] = useState<Filters>(() => ({
        workflow: params.get("workflow") ?? "",
        branch: params.get("branch") ?? "",
        event: params.get("event") ?? "",
        status: params.get("status") ?? ""
    }));
    // The branch is typed, so it is asked for once the typing stops.
    const [branch, setBranch] = useState(filters.branch);

    const filter = useCallback((change: Partial<Filters>) => {
        setFilters((now) => {
            const next = { ...now, ...change };
            const search = new URLSearchParams(window.location.search);
            for (const name of FILTERS) {
                if (next[name]) search.set(name, next[name]);
                else search.delete(name);
            }
            window.history.replaceState(null, "", `?${search}`);
            return next;
        });
    }, []);

    useEffect(() => {
        const value = branch.trim();
        if (value === filters.branch) return;
        const timer = window.setTimeout(() => filter({ branch: value }), 400);
        return () => window.clearTimeout(timer);
    }, [branch, filters.branch, filter]);

    const workflows = useLive<WorkflowView[]>(
        `workflows:${repo}`,
        (signal) => readPoll<Read<WorkflowView[]>>("/api/runners/workflows", { repo }, signal),
        () => null
    );
    const query = { repo, ...filters };
    const key = `runs:${new URLSearchParams(query)}`;
    const first = useLive<RunPage>(
        key,
        (signal) => readPoll<Read<RunPage>>("/api/runners/runs", query, signal),
        (data) => (data?.runs.some((run) => run.status !== "completed") ? 5_000 : 30_000)
    );

    const [older, setOlder] = useState<{ key: string; runs: RunView[]; next: number | null; problem: Problem | null }>();
    const more = older?.key === key ? older : undefined;
    const next = more ? more.next : (first.data?.next ?? null);
    const end = useRef<HTMLDivElement>(null);
    const loading = useRef(false);

    useEffect(() => {
        const marker = end.current;
        if (!marker || !next) return;
        const observer = new IntersectionObserver((entries) => {
            if (!entries[0]?.isIntersecting || loading.current) return;
            loading.current = true;
            readPoll<Read<RunPage>>("/api/runners/runs", { ...query, page: String(next) })
                .then((answer) =>
                    setOlder({
                        key,
                        runs: [...(more?.runs ?? []), ...(answer.data?.runs ?? [])],
                        next: answer.data ? answer.data.next : null,
                        problem: answer.problem ?? null
                    })
                )
                .catch(() => setOlder({ key, runs: more?.runs ?? [], next: null, problem: "github" }))
                .finally(() => {
                    loading.current = false;
                });
        });
        observer.observe(marker);
        return () => observer.disconnect();
    });

    // A run that arrived since pushes another onto the next page: shown once.
    const seen = new Set<number>();
    const runs = [...(first.data?.runs ?? []), ...(more?.runs ?? [])].filter(
        (run) => !seen.has(run.id) && seen.add(run.id)
    );

    return (
        <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
                <Select
                    aria-label={t("view.filters.workflow")}
                    className="w-52"
                    value={filters.workflow || "all"}
                    onValueChange={(value) => filter({ workflow: value === "all" ? "" : value })}
                    options={[
                        { value: "all", label: t("view.filters.everyWorkflow") },
                        ...(workflows.data ?? []).map((entry) => ({ value: String(entry.id), label: entry.name }))
                    ]}
                />
                <Input
                    type="search"
                    className="w-48"
                    maxLength={255}
                    aria-label={t("view.filters.branch")}
                    placeholder={t("view.filters.branch")}
                    value={branch}
                    onChange={(event) => setBranch(event.target.value)}
                />
                <Select
                    aria-label={t("view.filters.event")}
                    className="w-44"
                    value={filters.event || "all"}
                    onValueChange={(value) => filter({ event: value === "all" ? "" : value })}
                    options={[
                        { value: "all", label: t("view.filters.everyEvent") },
                        ...EVENTS.map((value) => ({ value, label: value }))
                    ]}
                />
                <Select
                    aria-label={t("view.filters.status")}
                    className="w-40"
                    value={filters.status || "all"}
                    onValueChange={(value) => filter({ status: value === "all" ? "" : value })}
                    options={[
                        { value: "all", label: t("view.filters.everyStatus") },
                        ...STATUSES.map((value, index) => ({
                            value,
                            label: t(`view.state.${STATUS_STATE[index]}` as NamespaceKey<"runners">)
                        }))
                    ]}
                />
            </div>
            <ProblemNote problem={first.problem ?? more?.problem ?? null} />
            {!first.data && !first.problem ? (
                <Skeleton className="h-40 w-full" />
            ) : runs.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("view.list.noRuns")}</p>
            ) : (
                <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                    {runs.map((run) => (
                        <RunRow key={run.id} repo={repo} run={run} />
                    ))}
                </ul>
            )}
            {next ? (
                <div ref={end}>
                    <Skeleton className="h-10 w-full" />
                </div>
            ) : null}
        </div>
    );
}

function RunRow({ repo, run }: { repo: string; run: RunView }) {
    const format = useDisplayFormat();
    return (
        <li className="flex items-start gap-3 px-3 py-2 text-xs">
            <StateIcon state={stateOf(run.status, run.conclusion)} />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
                <Link
                    href={`/apps/runners/repos/${repo}/runs/${run.id}`}
                    className="truncate text-sm font-medium underline-offset-2 hover:underline"
                    title={run.subject}
                >
                    {run.subject || run.workflow}
                </Link>
                <span className="truncate text-muted-foreground">{`${run.workflow} #${run.number} - ${run.event}`}</span>
                <span className="text-muted-foreground">
                    <RefLinks
                        repo={repo}
                        sha={run.sha}
                        branch={run.branch}
                        pullRequest={run.pullRequest}
                        actor={run.actor}
                    />
                </span>
            </div>
            <span className="flex shrink-0 flex-col items-end text-muted-foreground">
                <span>{format.dateTime(run.startedAt)}</span>
                <span className="tabular-nums">{elapsed(run.startedAt, run.finishedAt)}</span>
            </span>
        </li>
    );
}
