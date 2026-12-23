"use client";

/**
 * The open pull requests, each with where its review stands and what can be
 * done to it. Read a page at a time; only the rows wait on GitHub.
 */

import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { reviewStates } from "./pulls-poll";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ReviewPull } from "@/lib/code-review/pull-requests";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    listReviewPullsAction,
    pausePullAction,
    resolveThreadsAction,
    reviewPullAction
} from "./actions";
import {
    Badge,
    Button,
    EmptyState,
    Select,
    Skeleton,
    cn,
    settingType,
    shellScroller,
    type BadgeProps
} from "@polaris/ui";

const ALL = "all";
/** How often a running review is asked after. */
const POLL_MS = 10_000;
/** A row's height before it is measured, in pixels. */
const ROW_HEIGHT = 60;

type RunState = "none" | "queued" | "running" | "succeeded" | "failed" | "cancelled";

const BADGES: Record<RunState, BadgeProps["variant"]> = {
    none: "neutral",
    queued: "neutral",
    running: "neutral",
    succeeded: "success",
    failed: "danger",
    cancelled: "neutral"
};

function stateOf(row: ReviewPull): RunState {
    const state = row.run?.state;
    return state && Object.hasOwn(BADGES, state) ? (state as RunState) : "none";
}

const keyOf = (row: ReviewPull) => `${row.repoId}#${row.number}`;

/** The rows with another page added. GitHub pages by latest activity, so a pull
 *  request that moved between two pages comes back: its newer copy is kept. */
function withPage(current: ReviewPull[], page: ReviewPull[]): ReviewPull[] {
    return [...new Map([...current, ...page].map((row) => [keyOf(row), row])).values()];
}

export function PullsList({
    repos,
    canManage
}: {
    repos: Array<{ id: string; repoFullName: string }>;
    canManage: boolean;
}) {
    const t = useTranslations("polar");
    const [repoId, setRepoId] = useState<string | null>(null);
    const [rows, setRows] = useState<ReviewPull[]>([]);
    const [next, setNext] = useState<string | null>(null);
    const [unreachable, setUnreachable] = useState<string[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    /** Pull requests whose pause or resume has not been answered yet. */
    const [pausing, setPausing] = useState<ReadonlySet<string>>(new Set());
    /** Which request the screen is waiting for, so an older answer is dropped. */
    const latest = useRef(0);

    const load = useCallback(
        async (repo: string | null, cursor: string | null) => {
            const mine = ++latest.current;
            setLoading(true);
            setError(null);
            const answer = await listReviewPullsAction({ repoId: repo, cursor }).catch(() => ({
                error: t("codeReview.pulls.errors.failed")
            }));
            if (mine !== latest.current) return;
            setLoading(false);
            if ("error" in answer) {
                setError(answer.error);
                return;
            }
            setRows((current) => (cursor ? withPage(current, answer.rows) : answer.rows));
            setUnreachable((current) =>
                cursor ? [...new Set([...current, ...answer.unreachable])] : answer.unreachable
            );
            setNext(answer.next);
        },
        [t]
    );

    useEffect(() => {
        setRows([]);
        setNext(null);
        void load(repoId, null);
    }, [repoId, load]);

    // While a review is queued or running, ask where it stands until none is.
    const active = JSON.stringify(
        rows
            .filter((row) => ["queued", "running"].includes(stateOf(row)))
            .slice(0, 100)
            .map((row) => ({ repoId: row.repoId, number: row.number }))
    );
    useEffect(() => {
        const pulls = JSON.parse(active) as Array<{ repoId: string; number: number }>;
        if (pulls.length === 0) return;
        const stop = new AbortController();
        let timer: number | undefined;
        const poll = async () => {
            if (!document.hidden) {
                const answer = await reviewStates(pulls, stop.signal).catch(() => null);
                if (stop.signal.aborted) return;
                if (answer && "states" in answer) {
                    const byKey = new Map(
                        answer.states.map((state) => [`${state.repoId}#${state.number}`, state])
                    );
                    setRows((current) =>
                        current.map((row) => {
                            const state = byKey.get(keyOf(row));
                            return state
                                ? { ...row, run: state.run, reviewedSha: state.reviewedSha }
                                : row;
                        })
                    );
                }
            }
            timer = window.setTimeout(() => void poll(), POLL_MS);
        };
        timer = window.setTimeout(() => void poll(), POLL_MS);
        return () => {
            stop.abort();
            window.clearTimeout(timer);
        };
    }, [active]);

    const patch = (key: string, change: (row: ReviewPull) => ReviewPull) =>
        setRows((current) => current.map((row) => (keyOf(row) === key ? change(row) : row)));

    const resolve = async (row: ReviewPull) => {
        setBusy(keyOf(row));
        setError(null);
        setNotice(null);
        const answer = await resolveThreadsAction({
            repoId: row.repoId,
            number: row.number
        }).catch(() => ({
            resolved: undefined,
            total: undefined,
            error: t("codeReview.pulls.errors.failed")
        }));
        setBusy(null);
        if (answer.error) setError(answer.error);
        else {
            const { resolved = 0, total = 0 } = answer;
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
        const answer = await reviewPullAction({
            repoId: row.repoId,
            number: row.number,
            full
        }).catch(() => ({ runId: undefined, error: t("codeReview.pulls.errors.failed") }));
        setBusy(null);
        if (answer.runId)
            patch(key, (current) => ({
                ...current,
                run: {
                    id: answer.runId!,
                    state: answer.error ? "failed" : "queued",
                    reason: answer.error ?? null
                }
            }));
        else if (answer.error) setError(answer.error);
    };

    const pause = async (row: ReviewPull) => {
        const key = keyOf(row);
        const paused = !row.paused;
        patch(key, (current) => ({ ...current, paused }));
        setPausing((current) => new Set(current).add(key));
        setError(null);
        const answer = await pausePullAction({
            repoId: row.repoId,
            number: row.number,
            paused
        }).catch(() => ({ error: t("codeReview.pulls.errors.failed") }));
        setPausing((current) => new Set([...current].filter((other) => other !== key)));
        if (!answer.error) return;
        patch(key, (current) => ({ ...current, paused: !paused }));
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

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <Select
                value={repoId ?? ALL}
                onValueChange={(value) => setRepoId(value === ALL ? null : value)}
                aria-label={t("codeReview.pulls.repository")}
                className="w-72 max-w-full"
                options={[
                    { value: ALL, label: t("codeReview.pulls.allRepositories") },
                    ...repos.map((repo) => ({ value: repo.id, label: repo.repoFullName }))
                ]}
            />
            {error ? (
                <div role="alert" className="flex flex-wrap items-center gap-2">
                    <p className={settingType.error}>{error}</p>
                    <Button size="sm" variant="outline" onClick={() => void load(repoId, null)}>
                        {t("codeReview.pulls.retry")}
                    </Button>
                </div>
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
            {rows.length > 0 ? (
                <WindowedPulls
                    rows={rows}
                    renderRow={(row) => (
                        <PullRow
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
            ) : null}
            {loading ? (
                <div className="flex flex-col gap-2" aria-busy="true">
                    <Skeleton className="h-14 w-full" />
                    <Skeleton className="h-14 w-full" />
                    <Skeleton className="h-14 w-full" />
                </div>
            ) : null}
            {!loading && !error && rows.length === 0 && !next ? (
                <EmptyState title={t("codeReview.pulls.empty")} />
            ) : null}
            {!loading && next ? (
                <Button
                    size="sm"
                    variant="outline"
                    className="self-center"
                    onClick={() => void load(repoId, next)}
                >
                    {t("codeReview.pulls.more")}
                </Button>
            ) : null}
        </div>
    );
}

/** The loaded pull requests, drawing only the ones on screen. */
function WindowedPulls({
    rows,
    renderRow
}: {
    rows: ReviewPull[];
    renderRow: (row: ReviewPull) => ReactNode;
}) {
    const list = useRef<HTMLUListElement>(null);
    const [margin, setMargin] = useState(0);
    const measure = useCallback(() => {
        const scroller = list.current ? shellScroller(list.current) : null;
        if (!list.current || !scroller) return;
        const top = list.current.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        setMargin(Math.round(top + scroller.scrollTop));
    }, []);
    useLayoutEffect(measure);
    useEffect(() => {
        window.addEventListener("resize", measure);
        return () => window.removeEventListener("resize", measure);
    }, [measure]);

    const virtualizer = useVirtualizer({
        count: rows.length,
        getScrollElement: () => (list.current ? shellScroller(list.current) : null),
        estimateSize: () => ROW_HEIGHT,
        overscan: 8,
        scrollMargin: margin,
        getItemKey: (index) => keyOf(rows[index]!),
        initialRect: { width: 1280, height: 1000 }
    });

    return (
        <div className="rounded-md border border-border">
            <ul ref={list} className="relative" style={{ height: virtualizer.getTotalSize() }}>
                {virtualizer.getVirtualItems().map((item) => (
                    <li
                        key={item.key}
                        ref={virtualizer.measureElement}
                        data-index={item.index}
                        aria-setsize={rows.length}
                        aria-posinset={item.index + 1}
                        className={cn(
                            "absolute inset-x-0 top-0",
                            item.index > 0 && "border-t border-border"
                        )}
                        style={{ transform: `translateY(${item.start - margin}px)` }}
                    >
                        {renderRow(rows[item.index]!)}
                    </li>
                ))}
            </ul>
        </div>
    );
}

function PullRow({
    row,
    canManage,
    busy,
    pausing,
    onReview,
    onResolve,
    onPause
}: {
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
    return (
        <div className="flex min-w-0 flex-wrap items-center gap-3 px-3 py-2">
            <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
                <a
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    title={row.title}
                    className={cn(
                        "flex min-w-0 items-center gap-1 hover:underline",
                        settingType.body
                    )}
                >
                    <span className="min-w-0 truncate font-medium">{row.title}</span>
                    <ExternalLink className="size-3.5 shrink-0" aria-hidden />
                    <span className="sr-only">{t("codeReview.pulls.openOnGithub")}</span>
                </a>
                <p className={cn(settingType.small, "min-w-0 truncate text-muted-foreground")}>
                    {row.repoFullName}#{row.number}
                    {row.author ? ` · ${row.author}` : ""}
                    {row.reviewedSha
                        ? ` · ${t(
                              row.reviewedSha === row.headSha
                                  ? "codeReview.pulls.reviewedLatest"
                                  : "codeReview.pulls.reviewedOlder",
                              { sha: row.reviewedSha.slice(0, 7) }
                          )}`
                        : ""}
                </p>
                {row.run?.reason ? <p className={settingType.error}>{row.run.reason}</p> : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
                {row.draft ? <Badge variant="neutral">{t("codeReview.pulls.draft")}</Badge> : null}
                {row.paused ? (
                    <Badge variant="neutral">{t("codeReview.pulls.paused")}</Badge>
                ) : null}
                <Badge variant={BADGES[state]}>{t(`codeReview.pulls.states.${state}`)}</Badge>
                {row.run ? (
                    <Link
                        href={`/automations/code-review/runs?run=${row.run.id}`}
                        prefetch={false}
                        className={cn(settingType.small, "text-primary hover:underline")}
                    >
                        {t("codeReview.pulls.openRun")}
                    </Link>
                ) : null}
                {canManage ? (
                    <>
                        <Button size="sm" variant="ghost" disabled={pausing} onClick={onPause}>
                            {t(row.paused ? "codeReview.pulls.resume" : "codeReview.pulls.pause")}
                        </Button>
                        <Button
                            size="sm"
                            variant="outline"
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
                        {row.reviewedSha ? (
                            <>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={busy || open || row.fromFork}
                                    onClick={() => onReview(true)}
                                >
                                    {t("codeReview.pulls.fullReview")}
                                </Button>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={busy}
                                    onClick={onResolve}
                                >
                                    {t("codeReview.pulls.resolve")}
                                </Button>
                            </>
                        ) : null}
                    </>
                ) : null}
            </div>
        </div>
    );
}
