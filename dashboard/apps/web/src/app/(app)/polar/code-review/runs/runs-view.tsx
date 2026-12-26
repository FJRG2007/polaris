"use client";

/**
 * Every run of code review, newest first, and the one place a run is started by
 * hand.
 *
 * Failures in a row with the same cause are one line, so an evening without
 * credit is a sentence and a button rather than a page of the same message.
 */

import Link from "next/link";
import { runAction } from "@/lib/run-action";
import { useRouter } from "next/navigation";
import { reviewRuns } from "../agent-polls";
import { RunGroupRow, RunRow } from "./run-row";
import { History, Pause, Play } from "lucide-react";
import { isTerminalRunState } from "@polaris/core";
import type { AgentPause } from "@/lib/agents/agent-pause";
import type { GithubInstallGap } from "@/lib/github-app-reach";
import { GithubAppGapNotice } from "@/components/github-app-gap";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import {
    cancelRunAction,
    retryRunAction,
    setAgentPauseAction,
    startRunAction,
    tryRunNowAction
} from "../agent-actions";
import {
    groupRuns,
    RUN_STATE_FILTERS,
    type ReviewRun,
    type RunEntry,
    type RunStateFilter
} from "@/lib/code-review/run-list";
import {
    PagedTable,
    PagedTableFilter,
    PagedTableToolbar,
    usePagedTable,
    type Narrowing
} from "@/components/paged-list/paged-table";
import {
    Button,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    EmptyState,
    SearchableSelect,
    Textarea,
    pollWhileVisible,
    settingType,
    cn
} from "@polaris/ui";

/** How often the list is read again: quickly while a run is going, and now and
 *  then otherwise, so one a pull request started shows up by itself. */
const LIVE_MS = 5_000;
const IDLE_MS = 30_000;
const ROW_ESTIMATE = 57;

interface RunsFilter {
    readonly state: RunStateFilter;
    readonly repoId: string | null;
    readonly runId: string | null;
}

const load = (cursor: string | null, params: Narrowing<RunsFilter>, limit?: number) =>
    reviewRuns({ cursor, query: params.query, ...params.filter, limit });

const entryKey = (entry: RunEntry) => (entry.kind === "group" ? `group:${entry.id}` : entry.run.id);

export function RunsView({
    repos,
    pause,
    canManage,
    runId
}: {
    /** The repositories that are on, by name. */
    repos: { id: string; name: string }[];
    /** Whether automatic runs are paused, and why; null when they start as usual. */
    pause: AgentPause | null;
    canManage: boolean;
    /** The one run a notification opened, shown alone. */
    runId: string | null;
}) {
    const t = useTranslations("agents");
    const router = useRouter();
    const table = usePagedTable<ReviewRun, RunsFilter>({
        cacheKey: `code-review-runs:${runId ?? ""}`,
        load,
        filter: { state: "all", repoId: null, runId }
    });
    const { list, filter, setFilter } = table;
    const { refresh } = list;
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
    const [open, setOpen] = useState<ReadonlySet<string>>(new Set(runId ? [runId] : []));
    const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set());
    const [starting, setStarting] = useState(false);

    // Drawn at once, put back if the server refuses.
    const [paused, setPaused] = useState(pause);
    useEffect(() => setPaused(pause), [pause]);
    const [toggling, setToggling] = useState(false);
    const togglePause = () => {
        const before = paused;
        const next = !before;
        setPaused(next ? { reason: "manual", since: new Date().toISOString() } : null);
        setToggling(true);
        void runAction(() => setAgentPauseAction({ paused: next }), setError).then((result) => {
            setToggling(false);
            if (!result || result.error) setPaused(before);
            if (result?.error) setError(result.error);
        });
    };

    // Read again behind the rows, without the table saying it is loading more.
    const [quiet, setQuiet] = useState(false);
    const loading = useRef(list.loading);
    loading.current = list.loading;
    const unread = useRef(false);
    unread.current = list.error !== null;
    const live = list.items.some((run) => !isTerminalRunState(run.state));
    useEffect(
        () =>
            pollWhileVisible(
                () => {
                    if (loading.current) return;
                    setQuiet(!unread.current);
                    void refresh().finally(() => setQuiet(false));
                },
                live ? LIVE_MS : IDLE_MS
            ),
        [live, refresh]
    );

    const press = (run: ReviewRun, action: () => Promise<{ runId?: string; error?: string }>) => {
        if (busy.has(run.id)) return;
        setError(null);
        setBusy((current) => new Set(current).add(run.id));
        void runAction(action, setError).then(async (result) => {
            if (runId && result?.runId) {
                router.push(`/polar/code-review/runs?run=${result.runId}`);
                return;
            }
            if (result?.error) setError(result.error);
            await refresh();
            setBusy((current) => {
                const next = new Set(current);
                next.delete(run.id);
                return next;
            });
        });
    };
    const actionsFor = (run: ReviewRun) => ({
        canManage,
        busy: busy.has(run.id),
        onRetry: (which: ReviewRun) => press(which, () => retryRunAction({ runId: which.id })),
        onStop: (which: ReviewRun) => press(which, () => cancelRunAction({ runId: which.id })),
        onTryNow: (which: ReviewRun) => press(which, () => tryRunNowAction({ runId: which.id }))
    });
    const toggleRun = (id: string) =>
        setOpen((current) => {
            const next = new Set(current);
            if (!next.delete(id)) next.add(id);
            return next;
        });
    const toggleGroup = (entry: Extract<RunEntry, { kind: "group" }>) =>
        setOpenGroups((current) => {
            const next = new Set(current);
            if (!entry.open) return next.add(entry.id);
            // Any of its runs may be the one it was opened by.
            for (const item of groupRuns(list.items, new Set([entry.id])))
                if (item.kind === "run" && item.nested) next.delete(item.run.id);
            return next;
        });

    const entries = useMemo(
        () => groupRuns(list.items, openGroups, list.hasMore),
        [list.items, openGroups, list.hasMore]
    );
    const state = {
        narrowed: table.narrowed,
        settled: table.settled || quiet,
        // Rows are grouped from the runs here, so a change made ahead of the
        // server goes to the runs list (`list.update`), never to these rows.
        list: { ...list, items: entries, loading: list.loading && !quiet, update: () => undefined }
    };
    const now = Date.now();

    const columns = [
        { label: t("runs.column.run"), className: "w-full max-w-0" },
        { label: t("runs.ranOn"), className: "hidden whitespace-nowrap lg:table-cell" },
        { label: t("runs.state"), className: "hidden whitespace-nowrap sm:table-cell" },
        { label: t("runs.column.when"), className: "hidden whitespace-nowrap sm:table-cell" },
        { label: t("runs.column.took"), className: "hidden whitespace-nowrap md:table-cell" },
        { label: t("runs.column.model"), className: "hidden whitespace-nowrap xl:table-cell" },
        { label: t("runs.column.actions"), className: "sr-only" }
    ];

    return (
        <div className="flex min-w-0 flex-col gap-4">
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}

            {paused ? (
                <div
                    role="status"
                    className="flex flex-wrap items-center gap-3 rounded-lg border border-warning-edge bg-warning-soft px-4 py-3"
                >
                    <Pause className="size-4 shrink-0 text-warning-ink" aria-hidden />
                    <div className={cn(settingType.body, "min-w-0 flex-[1_1_16rem]")}>
                        <p className="font-medium text-foreground">{t("runs.paused.title")}</p>
                        <p className="text-muted-foreground">
                            {paused.reason === "credits"
                                ? t("runs.paused.credits")
                                : t("runs.paused.manual")}
                        </p>
                    </div>
                    {canManage ? (
                        <Button
                            className="ms-auto"
                            size="sm"
                            disabled={toggling}
                            onClick={togglePause}
                        >
                            <Play className="size-4 shrink-0" aria-hidden />
                            {t("runs.paused.resume")}
                        </Button>
                    ) : null}
                </div>
            ) : null}

            {runId ? (
                <Link
                    href="/polar/code-review/runs"
                    className={cn(
                        settingType.body,
                        "w-fit text-muted-foreground hover:text-foreground hover:underline"
                    )}
                >
                    {t("runs.showAll")}
                </Link>
            ) : (
                <PagedTableToolbar
                    query={table.query}
                    setQuery={table.setQuery}
                    searchLabel={t("runs.search")}
                >
                    {repos.length > 1 ? (
                        <SearchableSelect
                            className="sm:w-52"
                            aria-label={t("sessions.form.repository")}
                            value={filter.repoId ?? "all"}
                            onValueChange={(next) =>
                                setFilter({ ...filter, repoId: next === "all" ? null : next })
                            }
                            searchPlaceholder={t("runs.searchRepos")}
                            emptyText={t("runs.noRepo")}
                            limit={100}
                            options={[
                                { value: "all", label: t("runs.allRepos") },
                                ...repos.map((repo) => ({ value: repo.id, label: repo.name }))
                            ]}
                        />
                    ) : null}
                    <PagedTableFilter
                        label={t("runs.state")}
                        value={filter.state}
                        onChange={(next) => setFilter({ ...filter, state: next })}
                        options={RUN_STATE_FILTERS.map((value) => ({
                            value,
                            label: t(`runs.filter.${value}`)
                        }))}
                    />
                    {canManage && !paused ? (
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={toggling}
                            title={t("runs.paused.pauseHint")}
                            onClick={togglePause}
                        >
                            <Pause className="size-4 shrink-0" aria-hidden />
                            {t("runs.paused.pause")}
                        </Button>
                    ) : null}
                    {canManage && repos.length > 0 ? (
                        <Button size="sm" onClick={() => setStarting(true)}>
                            <Play className="size-4 shrink-0" aria-hidden />
                            {t("runs.start")}
                        </Button>
                    ) : null}
                </PagedTableToolbar>
            )}

            <PagedTable<RunEntry>
                state={state}
                columns={columns}
                estimate={ROW_ESTIMATE}
                getKey={entryKey}
                noMatch={t("runs.noMatch")}
                empty={
                    <EmptyState
                        icon={<History />}
                        title={runId ? t("runs.gone") : t("runs.noneTitle")}
                        description={runId ? undefined : t("runs.none")}
                    />
                }
                renderRow={(entry, rowProps) =>
                    entry.kind === "group" ? (
                        <RunGroupRow
                            key={entryKey(entry)}
                            entry={entry}
                            span={columns.length}
                            rowProps={rowProps}
                            actions={actionsFor(entry.run)}
                            onToggle={() => toggleGroup(entry)}
                        />
                    ) : (
                        <RunRow
                            key={entryKey(entry)}
                            run={entry.run}
                            nested={entry.nested}
                            open={open.has(entry.run.id)}
                            now={now}
                            rowProps={rowProps}
                            actions={actionsFor(entry.run)}
                            onToggle={() => toggleRun(entry.run.id)}
                        />
                    )
                }
            />

            {starting ? (
                <StartRunDialog
                    repos={repos.map((repo) => repo.name)}
                    onClose={() => setStarting(false)}
                    onStarted={() => void refresh()}
                />
            ) : null}
        </div>
    );
}

function StartRunDialog({
    repos,
    onClose,
    onStarted
}: {
    repos: string[];
    onClose: () => void;
    onStarted: () => void;
}) {
    const t = useTranslations("agents");
    const tcommon = useTranslations("common");
    const [repoFullName, setRepoFullName] = useState(repos[0] ?? "");
    const [prompt, setPrompt] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [gap, setGap] = useState<GithubInstallGap | null>(null);
    const [pending, startTransition] = useTransition();

    const start = () => {
        startTransition(() => {
            void (async () => {
                setGap(null);
                const result = await runAction(
                    () => startRunAction({ repoFullName, prompt, issueNumber: null, mode: null }),
                    setError
                );
                if (result && !result.error) {
                    onStarted();
                    onClose();
                } else if (result?.error) {
                    setGap(result.githubGap ?? null);
                    setError(result.githubGap ? null : result.error);
                }
            })();
        });
    };

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("runs.start")}</DialogTitle>
                </DialogHeader>
                <div className="space-y-4">
                    <div className="space-y-1">
                        <label className={cn(settingType.body, "font-medium")}>
                            {t("sessions.form.repository")}
                        </label>
                        <SearchableSelect
                            value={repoFullName}
                            onValueChange={(value) => {
                                setRepoFullName(value);
                                setGap(null);
                            }}
                            searchPlaceholder={t("runs.searchRepos")}
                            emptyText={t("runs.noRepo")}
                            options={repos.map((name) => ({ value: name, label: name }))}
                        />
                    </div>
                    <div className="space-y-1">
                        <label className={cn(settingType.body, "font-medium")}>
                            {t("runs.what")}
                        </label>
                        <Textarea
                            rows={5}
                            value={prompt}
                            onChange={(event) => setPrompt(event.target.value)}
                            placeholder={t("runs.whatPlaceholder")}
                        />
                    </div>
                    {gap ? (
                        <GithubAppGapNotice gap={gap} checking={pending} onCheckAgain={start} />
                    ) : null}
                    {error ? <p className={cn(settingType.body, "text-danger")}>{error}</p> : null}
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>
                        {tcommon("actions.cancel")}
                    </Button>
                    <Button
                        onClick={start}
                        disabled={!repoFullName || prompt.trim().length === 0 || pending}
                    >
                        {pending ? t("runs.starting") : t("sessions.form.submit")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
