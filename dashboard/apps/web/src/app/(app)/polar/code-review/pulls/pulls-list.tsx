"use client";

/**
 * The open pull requests, each with where its review stands, what it found and
 * what can be done to it, searchable and filterable. Read a page at a time as
 * somebody scrolls; only the rows wait on GitHub.
 */

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
    CheckCheck,
    Code2,
    Ellipsis,
    ExternalLink,
    GitPullRequest,
    ListTree,
    Pause,
    Play,
    RotateCcw
} from "lucide-react";
import type { VirtualRowProps } from "@/components/paged-list/virtual-table-body";
import { ListFilters } from "@/components/paged-list/list-filters";
import type { PullStateFilter, ReviewPull } from "@/lib/code-review/pull-requests";
import {
    PULL_INVOLVEMENTS,
    PULL_LIFECYCLES,
    type PullInvolvement,
    type PullLifecycle
} from "@/lib/code-review/pull-filters";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    PagedTable,
    PagedTableFilter,
    PagedTableToolbar,
    usePagedTable,
    type Narrowing
} from "@/components/paged-list/paged-table";
import {
    listPulls,
    pausePull,
    pullHead,
    resolveThreads,
    reviewPull,
    reviewStates
} from "./pulls-poll";
import {
    Badge,
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    EmptyState,
    Input,
    Select,
    cn,
    settingType,
    type BadgeProps
} from "@polaris/ui";

const ALL = "all";
/** How often a running review is asked after. */
const POLL_MS = 10_000;
/** How long typing an author settles before the list is asked again. */
const AUTHOR_SETTLE_MS = 300;
/** A row's height before it is measured, in pixels. */
const ROW_HEIGHT = 72;

type RunState = "none" | "queued" | "running" | "succeeded" | "failed" | "cancelled";

const BADGES: Record<RunState, BadgeProps["variant"]> = {
    none: "neutral",
    queued: "neutral",
    running: "neutral",
    succeeded: "success",
    failed: "danger",
    cancelled: "neutral"
};

interface Filter {
    repoId: string;
    state: PullStateFilter;
    author: string;
    findings: "all" | "open";
    lifecycle: PullLifecycle;
    who: PullInvolvement;
}

const NO_FILTER: Filter = {
    repoId: ALL,
    state: "all",
    author: "",
    findings: "all",
    lifecycle: "open",
    who: "anyone"
};

function stateOf(row: ReviewPull): RunState {
    const state = row.run?.state;
    return state && Object.hasOwn(BADGES, state) ? (state as RunState) : "none";
}

const keyOf = (row: Pick<ReviewPull, "repoId" | "number">) => `${row.repoId}#${row.number}`;

/** The workbench with a new task on the repository and its words filled in,
 *  for the person to read and send. */
const startHref = (repo: string, prompt: string) =>
    `/polar?${new URLSearchParams({ session: "new", repo, prompt })}`;

export function PullsList({
    repos,
    canManage
}: {
    repos: Array<{ id: string; repoFullName: string }>;
    canManage: boolean;
}) {
    const t = useTranslations("polar");
    const [unreachable, setUnreachable] = useState<string[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    /** Pull requests whose pause or resume has not been answered yet. */
    const [pausing, setPausing] = useState<ReadonlySet<string>>(new Set());
    /** What happened to a row after its page was read. Kept over the pages, so a
     *  row repeated by a later page does not undo a press. */
    const [changes, setChanges] = useState<Record<string, Partial<ReviewPull>>>({});

    const load = async (cursor: string | null, params: Narrowing<Filter>) => {
        // A filter kept from before these two existed has neither.
        const { repoId, state, author, findings, lifecycle = "open", who = "anyone" } =
            params.filter;
        const answer = await listPulls({
            repoId: repoId === ALL ? null : repoId,
            cursor,
            query: params.query,
            state,
            author,
            findings: findings === "open",
            lifecycle,
            who
        }).catch(() => ({ error: t("codeReview.pulls.errors.failed") }));
        if ("error" in answer) return { error: answer.error };
        setUnreachable((current) =>
            cursor ? [...new Set([...current, ...answer.unreachable])] : answer.unreachable
        );
        // A first page is GitHub's word now: what was patched over an older one goes.
        if (!cursor) setChanges({});
        return { items: answer.rows, next: answer.next };
    };

    const table = usePagedTable<ReviewPull, Filter>({
        cacheKey: "code-review-pulls",
        load,
        filter: NO_FILTER
    });
    const { list, filter, setFilter } = table;

    const [author, setAuthor] = useState("");
    useEffect(() => {
        const timer = setTimeout(() => {
            const next = author.trim();
            if (next !== filter.author) setFilter({ ...filter, author: next });
        }, AUTHOR_SETTLE_MS);
        return () => clearTimeout(timer);
    }, [author, filter, setFilter]);

    // GitHub pages by latest activity, so a pull request that moved between two
    // pages comes back: its newer copy is kept.
    const rows = useMemo(
        () =>
            [...new Map(list.items.map((row) => [keyOf(row), row])).values()].map((row) => ({
                ...row,
                ...changes[keyOf(row)]
            })),
        [list.items, changes]
    );

    const patch = (key: string, change: Partial<ReviewPull>) =>
        setChanges((current) => ({ ...current, [key]: { ...current[key], ...change } }));

    // While a review is queued or running, ask where it stands until none is.
    const active = JSON.stringify(
        rows
            .filter((row) => ["queued", "running"].includes(stateOf(row)))
            .slice(0, 100)
            .map((row) => ({ repoId: row.repoId, number: row.number }))
    );
    const patcher = useRef(patch);
    patcher.current = patch;
    useEffect(() => {
        const pulls = JSON.parse(active) as Array<{ repoId: string; number: number }>;
        if (pulls.length === 0) return;
        const stop = new AbortController();
        let timer: number | undefined;
        const poll = async () => {
            if (!document.hidden) {
                const answer = await reviewStates(pulls, stop.signal).catch(() => null);
                if (answer && "states" in answer)
                    for (const state of answer.states) {
                        const key = keyOf(state);
                        const done = !["queued", "running"].includes(state.run?.state ?? "");
                        // The head is unknown until asked: the listed one may
                        // be older than what was just reviewed.
                        patcher.current(key, {
                            run: state.run,
                            reviewedSha: state.reviewedSha,
                            ...(done ? { headSha: "" } : {})
                        });
                        if (done)
                            void pullHead(state.repoId, state.number)
                                .then((head) => {
                                    if (head.headSha)
                                        patcher.current(key, { headSha: head.headSha });
                                })
                                .catch(() => undefined);
                    }
                if (stop.signal.aborted) return;
            }
            timer = window.setTimeout(() => void poll(), POLL_MS);
        };
        timer = window.setTimeout(() => void poll(), POLL_MS);
        return () => {
            stop.abort();
            window.clearTimeout(timer);
        };
    }, [active]);

    const resolve = async (row: ReviewPull) => {
        const key = keyOf(row);
        setBusy(key);
        setError(null);
        setNotice(null);
        const answer = await resolveThreads({ repoId: row.repoId, number: row.number }).catch(
            () => ({
                resolved: undefined,
                total: undefined,
                error: t("codeReview.pulls.errors.failed")
            })
        );
        setBusy(null);
        if (answer.error) setError(answer.error);
        else {
            const { resolved = 0, total = 0 } = answer;
            patch(key, { openFindings: total - resolved, moreFindings: false });
            setNotice(
                resolved < total
                    ? t("codeReview.pulls.resolvedSome", { resolved, total })
                    : t("codeReview.pulls.resolved", { count: resolved })
            );
        }
    };

    const review = async (row: ReviewPull, full: boolean) => {
        const key = keyOf(row);
        setBusy(key);
        setError(null);
        const answer = await reviewPull({ repoId: row.repoId, number: row.number, full }).catch(
            () => ({ runId: undefined, error: t("codeReview.pulls.errors.failed") })
        );
        setBusy(null);
        if (answer.runId)
            patch(key, {
                run: {
                    id: answer.runId,
                    state: answer.error ? "failed" : "queued",
                    reason: answer.error ?? null
                }
            });
        else if (answer.error) setError(answer.error);
    };

    const pause = async (row: ReviewPull) => {
        const key = keyOf(row);
        const paused = !row.paused;
        patch(key, { paused });
        setPausing((current) => new Set(current).add(key));
        setError(null);
        const answer = await pausePull({ repoId: row.repoId, number: row.number, paused }).catch(
            () => ({ error: t("codeReview.pulls.errors.failed") })
        );
        setPausing((current) => new Set([...current].filter((other) => other !== key)));
        if (!answer.error) return;
        patch(key, { paused: !paused });
        setError(answer.error);
    };

    if (repos.length === 0)
        return (
            <EmptyState
                title={t("codeReview.pulls.noRepos")}
                action={
                    <Link href="/polar/code-review/repositories" className="text-primary underline">
                        {t("codeReview.add.button")}
                    </Link>
                }
            />
        );

    const states: Record<PullStateFilter, string> = {
        all: t("codeReview.pulls.filters.anyState"),
        reviewed: t("codeReview.pulls.filters.reviewed"),
        reviewing: t("codeReview.pulls.filters.reviewing"),
        failed: t("codeReview.pulls.states.failed"),
        unreviewed: t("codeReview.pulls.states.none"),
        paused: t("codeReview.pulls.paused")
    };

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <PagedTableToolbar
                query={table.query}
                setQuery={table.setQuery}
                searchLabel={t("codeReview.pulls.search")}
                compact
            >
                <ListFilters
                    label={t("codeReview.pulls.filters.label")}
                    active={
                        Number(filter.repoId !== ALL) +
                        Number(filter.state !== "all") +
                        Number(filter.findings !== "all") +
                        Number(filter.author !== "") +
                        Number((filter.lifecycle ?? "open") !== "open") +
                        Number((filter.who ?? "anyone") !== "anyone")
                    }
                >
                    <Select
                        value={filter.repoId}
                        onValueChange={(repoId) => setFilter({ ...filter, repoId })}
                        aria-label={t("codeReview.pulls.repository")}
                        className="min-w-0 sm:w-56"
                        options={[
                            { value: ALL, label: t("codeReview.pulls.allRepositories") },
                            ...repos.map((repo) => ({ value: repo.id, label: repo.repoFullName }))
                        ]}
                    />
                    <PagedTableFilter
                        label={t("codeReview.pulls.filters.lifecycle")}
                        value={filter.lifecycle ?? "open"}
                        options={PULL_LIFECYCLES.map((value) => ({
                            value,
                            label: t(`codeReview.pulls.filters.lifecycles.${value}`)
                        }))}
                        onChange={(lifecycle) => setFilter({ ...filter, lifecycle })}
                    />
                    <PagedTableFilter
                        label={t("codeReview.pulls.filters.who")}
                        value={filter.who ?? "anyone"}
                        options={PULL_INVOLVEMENTS.map((value) => ({
                            value,
                            label: t(`codeReview.pulls.filters.whom.${value}`)
                        }))}
                        onChange={(who) => setFilter({ ...filter, who })}
                    />
                    <PagedTableFilter
                        label={t("codeReview.pulls.filters.state")}
                        value={filter.state}
                        options={(Object.keys(states) as PullStateFilter[]).map((value) => ({
                            value,
                            label: states[value]
                        }))}
                        onChange={(state) => setFilter({ ...filter, state })}
                    />
                    <PagedTableFilter
                        label={t("codeReview.pulls.filters.findings")}
                        value={filter.findings}
                        options={[
                            { value: "all", label: t("codeReview.pulls.filters.anyFindings") },
                            { value: "open", label: t("codeReview.pulls.filters.openFindings") }
                        ]}
                        onChange={(findings) => setFilter({ ...filter, findings })}
                    />
                    <Input
                        className="min-w-0 sm:w-40"
                        value={author}
                        maxLength={60}
                        onChange={(event) => setAuthor(event.target.value)}
                        placeholder={t("codeReview.pulls.filters.author")}
                        aria-label={t("codeReview.pulls.filters.author")}
                    />
                </ListFilters>
            </PagedTableToolbar>
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
            {notice ? (
                <p role="status" className={settingType.hint}>
                    {notice}
                </p>
            ) : null}
            {unreachable.length > 0 ? (
                <p role="status" className={settingType.hint}>
                    {t("codeReview.pulls.unreachable", { names: unreachable.join(", ") })}
                </p>
            ) : null}
            <PagedTable
                state={{ ...table, list: { ...list, items: rows } }}
                columns={[{ label: t("codeReview.pulls.column") }]}
                estimate={ROW_HEIGHT}
                getKey={keyOf}
                noMatch={t("codeReview.pulls.noMatch")}
                empty={<EmptyState icon={<GitPullRequest />} title={t("codeReview.pulls.empty")} />}
                renderRow={(row, rowProps) => (
                    <PullRow
                        key={keyOf(row)}
                        rowProps={rowProps}
                        row={row}
                        canManage={canManage}
                        busy={busy === keyOf(row)}
                        pausing={pausing.has(keyOf(row))}
                        onReview={(full) => void review(row, full)}
                        onResolve={() => void resolve(row)}
                        onPause={() => void pause(row)}
                    />
                )}
            />
        </div>
    );
}

function PullRow({
    rowProps,
    row,
    canManage,
    busy,
    pausing,
    onReview,
    onResolve,
    onPause
}: {
    rowProps: VirtualRowProps;
    row: ReviewPull;
    canManage: boolean;
    busy: boolean;
    pausing: boolean;
    onReview: (full: boolean) => void;
    onResolve: () => void;
    onPause: () => void;
}) {
    const t = useTranslations("polar");
    const state = stateOf(row);
    const open = state === "queued" || state === "running";
    const url = `https://github.com/${row.repoFullName}/pull/${row.number}`;
    const reviewed = !row.reviewedSha
        ? null
        : t(
              !row.headSha
                  ? "codeReview.pulls.reviewedAt"
                  : row.reviewedSha === row.headSha
                    ? "codeReview.pulls.reviewedLatest"
                    : "codeReview.pulls.reviewedOlder",
              { sha: row.reviewedSha.slice(0, 7) }
          );
    return (
        <tr {...rowProps} className="border-t border-border">
            <td className="w-full max-w-0 px-3 py-2">
                <div className="flex min-w-0 flex-wrap items-center gap-3">
                    <div className="flex min-w-0 flex-1 basis-full flex-col gap-1 sm:basis-64">
                        <a
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                            title={row.title}
                            className="flex min-w-0 items-center gap-1 hover:underline"
                        >
                            <span className="min-w-0 truncate font-medium">{row.title}</span>
                            <ExternalLink className="size-3.5 shrink-0" aria-hidden />
                            <span className="sr-only">{t("codeReview.pulls.openOnGithub")}</span>
                        </a>
                        <p
                            className={cn(
                                settingType.small,
                                "min-w-0 truncate text-muted-foreground"
                            )}
                        >
                            {row.repoFullName}#{row.number}
                            {row.author ? ` · ${row.author}` : ""}
                            {reviewed ? ` · ${reviewed}` : ""}
                        </p>
                        {row.run?.reason ? (
                            <p className={cn(settingType.error, "break-words")}>{row.run.reason}</p>
                        ) : null}
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-2 sm:justify-end">
                        {row.draft ? (
                            <Badge variant="neutral">{t("codeReview.pulls.draft")}</Badge>
                        ) : null}
                        {row.paused ? (
                            <Badge variant="neutral">{t("codeReview.pulls.paused")}</Badge>
                        ) : null}
                        <Badge variant={BADGES[state]}>
                            {t(`codeReview.pulls.states.${state}`)}
                        </Badge>
                        {row.openFindings !== null ? (
                            <Badge variant={row.openFindings > 0 ? "danger" : "neutral"}>
                                {row.moreFindings
                                    ? t("codeReview.pulls.findingsMore", {
                                          count: row.openFindings
                                      })
                                    : t("codeReview.pulls.findings", { count: row.openFindings })}
                            </Badge>
                        ) : null}
                    </div>
                    <div className="ms-auto flex shrink-0 items-center gap-1">
                        {canManage ? (
                            <Button
                                size="sm"
                                variant="outline"
                                className="sm:min-w-28"
                                disabled={busy || open || row.fromFork}
                                title={row.fromFork ? t("codeReview.pulls.errors.fork") : undefined}
                                onClick={() => onReview(!row.reviewedSha)}
                            >
                                {t(
                                    row.reviewedSha
                                        ? "codeReview.pulls.reviewAgain"
                                        : "codeReview.pulls.reviewNow"
                                )}
                            </Button>
                        ) : null}
                        {canManage || row.run ? (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        aria-label={t("codeReview.pulls.more", {
                                            title: row.title
                                        })}
                                        title={t("codeReview.pulls.moreActions")}
                                    >
                                        <Ellipsis className="size-4" />
                                    </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                    {row.run ? (
                                        <DropdownMenuItem asChild>
                                            <Link
                                                href={`/polar/code-review/runs?run=${row.run.id}`}
                                                prefetch={false}
                                            >
                                                <ListTree />
                                                {t("codeReview.pulls.openRun")}
                                            </Link>
                                        </DropdownMenuItem>
                                    ) : null}
                                    {canManage && row.reviewedSha ? (
                                        <>
                                            <DropdownMenuItem
                                                disabled={busy || open || row.fromFork}
                                                onSelect={() => onReview(true)}
                                            >
                                                <RotateCcw />
                                                {t("codeReview.pulls.fullReview")}
                                            </DropdownMenuItem>
                                            <DropdownMenuItem
                                                disabled={busy || row.openFindings === 0}
                                                onSelect={onResolve}
                                            >
                                                <CheckCheck />
                                                {t("codeReview.pulls.resolve")}
                                            </DropdownMenuItem>
                                        </>
                                    ) : null}
                                    {/* A fork's code is a stranger's, so no agent is started on it from here. */}
                                    {canManage && !row.fromFork ? (
                                        <DropdownMenuItem asChild>
                                            <Link
                                                href={startHref(
                                                    row.repoFullName,
                                                    t("codeReview.pulls.startPrompt", {
                                                        number: row.number,
                                                        url
                                                    })
                                                )}
                                                prefetch={false}
                                            >
                                                <Code2 />
                                                {t("codeReview.pulls.startSession")}
                                            </Link>
                                        </DropdownMenuItem>
                                    ) : null}
                                    {canManage ? (
                                        <DropdownMenuItem disabled={pausing} onSelect={onPause}>
                                            {row.paused ? <Play /> : <Pause />}
                                            {t(
                                                row.paused
                                                    ? "codeReview.pulls.resume"
                                                    : "codeReview.pulls.pause"
                                            )}
                                        </DropdownMenuItem>
                                    ) : null}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        ) : null}
                    </div>
                </div>
            </td>
        </tr>
    );
}
