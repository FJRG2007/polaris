"use client";

/**
 * Workflow runs, newest first, of one repository or of every served one, a page
 * at a time as the end comes into view. The filters live in the address. GitHub
 * narrows by branch, event, status, actor and date; the text, and the workflow
 * across repositories, narrow what is loaded.
 */

import { RowsWaiting } from "./waiting";
import Link from "next/link";
import { readPoll } from "@/lib/poll-fetch";
import { useSearchParams } from "next/navigation";
import { BulkRuns } from "./bulk-runs";
import type { NamespaceKey } from "@/lib/i18n/types";
import { useDisplayFormat } from "@/components/display-format";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Checkbox, DateInput, Input, Select, useRowSelection } from "@polaris/ui";
import type { Problem, Read, RunPage, RunView, WorkflowView } from "@/lib/runners/actions-api";
import { elapsed, keptReads, ProblemNote, RefLinks, StateIcon, stateOf, useLive } from "@/app/(app)/apps/runners/live";

const STATUSES = [
    ["queued", "state.queued"],
    ["in_progress", "state.running"],
    ["success", "state.success"],
    ["failure", "state.failure"],
    ["cancelled", "state.canceled"],
    ["skipped", "state.skipped"],
    ["waiting", "filters.waiting"],
    ["action_required", "filters.needsApproval"]
] as const;
const EVENTS = ["push", "pull_request", "workflow_dispatch", "schedule", "release", "merge_group"] as const;
const FILTERS = ["repo", "workflow", "branch", "event", "status", "actor", "from", "to", "q"] as const;
/** Typed, so asked for once the typing stops. */
const TYPED = ["branch", "actor", "q"] as const;

type Filters = Record<(typeof FILTERS)[number], string>;
export type ListedRun = RunView & { repo: string };

interface Listed {
    runs: ListedRun[];
    next: number | null;
}

/** A run as a list on this tab last showed it, for its own screen to open with. */
export function knownRun(repo: string, id: number): RunView | null {
    for (const held of keptReads()) {
        const runs = (held as Partial<Listed> | null)?.runs;
        const run = Array.isArray(runs) ? runs.find((entry) => entry.id === id && entry.repo === repo) : undefined;
        if (run) return run;
    }
    return null;
}

export function RunList({ repo, repos = [] }: { repo?: string; repos?: readonly string[] }) {
    const t = useTranslations("runners");
    const params = useSearchParams();
    const [filters, setFilters] = useState<Filters>(
        () => Object.fromEntries(FILTERS.map((name) => [name, params.get(name) ?? ""])) as Filters
    );
    const [typed, setTyped] = useState(() => ({ branch: filters.branch, actor: filters.actor, q: filters.q }));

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
        const change = Object.fromEntries(
            TYPED.filter((name) => typed[name].trim() !== filters[name]).map((name) => [name, typed[name].trim()])
        );
        if (Object.keys(change).length === 0) return;
        const timer = window.setTimeout(() => filter(change), 400);
        return () => window.clearTimeout(timer);
    }, [typed, filters, filter]);

    const workflows = useLive<WorkflowView[]>(
        `workflows:${repo ?? ""}`,
        async (signal) =>
            repo ? readPoll<Read<WorkflowView[]>>("/api/runners/workflows", { repo }, signal) : { data: [] },
        () => null
    );

    const path = repo ? "/api/runners/runs" : "/api/runners/all-runs";
    const query: Record<string, string> = {
        repo: repo ?? filters.repo,
        workflow: repo ? filters.workflow : "",
        branch: filters.branch,
        event: filters.event,
        status: filters.status,
        actor: filters.actor,
        from: filters.from,
        to: filters.to
    };
    const key = `runs:${repo ?? "*"}:${new URLSearchParams(query)}`;
    const load = async (extra: Record<string, string>, signal?: AbortSignal): Promise<Read<Listed>> => {
        if (repo) {
            const answer = await readPoll<Read<RunPage>>(path, { ...query, ...extra }, signal);
            return answer.data
                ? { ...answer, data: { ...answer.data, runs: answer.data.runs.map((run) => ({ ...run, repo })) } }
                : { problem: answer.problem as Problem };
        }
        return readPoll<Read<Listed>>(path, { ...query, ...extra }, signal);
    };
    const first = useLive<Listed>(
        key,
        (signal) => load({}, signal),
        // Across every repository is asked less often: each one costs a request.
        (data) => (repo && data?.runs.some((run) => run.status !== "completed") ? 5_000 : 30_000)
    );

    const [older, setOlder] = useState<Listed & { key: string; problem: Problem | null }>();
    const more = older?.key === key ? older : undefined;
    const next = more ? more.next : (first.data?.next ?? null);
    const loading = useRef(false);
    const loadMore = () => {
        if (!next || loading.current) return;
        loading.current = true;
        load({ page: String(next) })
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
    };

    // A run that arrived since pushes another onto the next page: shown once.
    const seen = new Set<number>();
    const loaded = [...(first.data?.runs ?? []), ...(more?.runs ?? [])].filter(
        (run) => !seen.has(run.id) && seen.add(run.id)
    );
    if (!repo) loaded.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    const words = filters.q.toLowerCase();
    const named = repo ? "" : filters.workflow;
    const runs = loaded.filter(
        (run) =>
            (!named || run.workflow === named) &&
            (!words ||
                [run.subject, run.workflow, run.branch, run.actor, run.repo, `#${run.number}`, run.sha]
                    .join(" ")
                    .toLowerCase()
                    .includes(words))
    );
    // Narrowed here, a short list would keep asking for pages on its own.
    const auto = !words && !named;

    const selection = useRowSelection(runs.map((run) => `${run.repo}:${run.id}`));
    const end = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const marker = end.current;
        if (!marker || !next || !auto) return;
        const observer = new IntersectionObserver((entries) => {
            if (entries[0]?.isIntersecting) loadMore();
        });
        observer.observe(marker);
        return () => observer.disconnect();
    });

    const select = (name: keyof Filters, label: string, every: string, options: Array<[string, string]>) => (
        <Select
            aria-label={label}
            className="w-44"
            value={filters[name] || "all"}
            onValueChange={(value) => filter({ [name]: value === "all" ? "" : value })}
            options={[{ value: "all", label: every }, ...options.map(([value, text]) => ({ value, label: text }))]}
        />
    );
    const input = (name: (typeof TYPED)[number], label: string) => (
        <Input
            type="search"
            className="w-44"
            maxLength={name === "actor" ? 39 : 255}
            aria-label={label}
            placeholder={label}
            value={typed[name]}
            onChange={(event) => setTyped((now) => ({ ...now, [name]: event.target.value }))}
        />
    );
    const day = (name: "from" | "to", label: string) => (
        <DateInput
            aria-label={label}
            title={label}
            placeholder={label}
            className="w-40"
            clearable
            value={filters[name]}
            onValueChange={(value) => filter({ [name]: value })}
        />
    );

    return (
        <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
                {input("q", t("view.filters.text"))}
                {repo
                    ? null
                    : select(
                          "repo",
                          t("runs.repository"),
                          t("runs.everyRepository"),
                          repos.map((value) => [value, value])
                      )}
                {select(
                    "workflow",
                    t("view.filters.workflow"),
                    t("view.filters.everyWorkflow"),
                    repo
                        ? (workflows.data ?? []).map((entry) => [String(entry.id), entry.name])
                        : [...new Set([...loaded.map((run) => run.workflow), ...(named ? [named] : [])])].map(
                              (value) => [value, value]
                          )
                )}
                {select(
                    "event",
                    t("view.filters.event"),
                    t("view.filters.everyEvent"),
                    EVENTS.map((value) => [value, value])
                )}
                {select(
                    "status",
                    t("view.filters.status"),
                    t("view.filters.everyStatus"),
                    STATUSES.map(([value, label]) => [value, t(`view.${label}` as NamespaceKey<"runners">)])
                )}
                {input("branch", t("view.filters.branch"))}
                {input("actor", t("view.filters.actor"))}
                {day("from", t("view.filters.from"))}
                {day("to", t("view.filters.to"))}
            </div>
            <BulkRuns
                runs={runs.filter((run) => selection.chosen.includes(`${run.repo}:${run.id}`))}
                onClear={selection.clear}
                onDone={() => {
                    setOlder(undefined);
                    first.refresh();
                }}
            />
            <ProblemNote problem={first.problem ?? more?.problem ?? null} />
            {!first.data && !first.problem ? (
                <RowsWaiting />
            ) : runs.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("view.list.noRuns")}</p>
            ) : (
                <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                    {runs.map((run) => (
                        <RunRow
                            key={run.id}
                            run={run}
                            showRepo={!repo}
                            chosen={selection.chosen.includes(`${run.repo}:${run.id}`)}
                            onPick={(event) => selection.pressBox(`${run.repo}:${run.id}`, event)}
                        />
                    ))}
                </ul>
            )}
            {next && auto ? (
                <div ref={end}>
                    <RowsWaiting rows={1} />
                </div>
            ) : next ? (
                <Button size="sm" variant="ghost" className="self-center" onClick={loadMore}>
                    {t("view.list.loadMore")}
                </Button>
            ) : null}
        </div>
    );
}

function RunRow({
    run,
    showRepo,
    chosen,
    onPick
}: {
    run: ListedRun;
    showRepo: boolean;
    chosen: boolean;
    onPick: (event: React.MouseEvent) => void;
}) {
    const t = useTranslations("runners");
    const format = useDisplayFormat();
    const base = `/apps/runners/repos/${run.repo}`;
    const link = "underline-offset-2 hover:underline";
    const workflow = showRepo
        ? `/apps/runners/activity?${new URLSearchParams({ repo: run.repo, workflow: run.workflow })}`
        : `${base}?${new URLSearchParams({ tab: "runs", q: run.workflow })}`;
    const event = `${showRepo ? "/apps/runners/activity?" : `${base}?tab=runs&`}event=${encodeURIComponent(run.event)}`;
    return (
        <li className="flex items-start gap-3 px-3 py-2 text-xs">
            <Checkbox
                readOnly
                checked={chosen}
                onClick={onPick}
                aria-label={t("view.bulk.pick", { number: run.number })}
            />
            <StateIcon state={stateOf(run.status, run.conclusion)} />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
                <Link href={`${base}/runs/${run.id}`} className={`truncate text-sm font-medium ${link}`} title={run.subject}>
                    {run.subject || run.workflow}
                </Link>
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-muted-foreground">
                    {showRepo ? (
                        <Link href={base} className={`truncate ${link}`}>
                            {run.repo}
                        </Link>
                    ) : null}
                    <a href={workflow} className={`truncate ${link}`} title={run.workflow}>
                        {run.workflow}
                    </a>
                    <Link href={`${base}/runs/${run.id}`} className={link}>{`#${run.number}`}</Link>
                    <a href={event} className={link}>
                        {run.event}
                    </a>
                </span>
                <span className="text-muted-foreground">
                    <RefLinks
                        repo={run.repo}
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
