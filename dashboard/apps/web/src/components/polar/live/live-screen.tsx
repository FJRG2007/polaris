"use client";

/**
 * Every Code session on one screen: a list with the ones waiting for the person
 * first, filtered by state, project and agent, and the chosen ones opened side
 * by side. One stream (the board's) says when to read again; nothing is asked
 * per session in the list.
 */

import { PAGE_COLUMN } from "@/lib/polar/page-column";
import * as ui from "@polaris/ui";
import { AGENT_CLIS } from "@polaris/core";
import { readPoll } from "@/lib/poll-fetch";
import { AgentLogo } from "@/components/logos";
import * as shape from "@/lib/polar/live/shape";
import { toolLine } from "@/lib/polar/step-words";
import { PagedPicker } from "@/components/paged-picker";
import { useVirtualizer } from "@tanstack/react-virtual";
import { LivePane } from "@/components/polar/live/live-pane";
import { Activity, Bot, RefreshCw, SearchX } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { boardOptionsAction } from "@/app/(app)/polar/board/actions";
import { durationOf, useNow } from "@/components/polar/polar-subagents";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CodeScreenHeader } from "@/components/polar/session-lifecycle/code-screen-header";

const ALL = "all";
/** Sessions opened side by side at once; each one reads itself again. */
const PANES_MOST = 6;
const SLOW_POLL_MS = 30_000;
const REFRESH_MS = 2_000;
const ROW_HEIGHT = 84;

type Option = { id: string; name: string };

const DOT: Record<shape.LiveSessionState, string> = {
    waiting: "bg-warning-ink",
    working: "bg-primary",
    failed: "bg-danger-ink",
    finished: "bg-foreground-subtle"
};

/** One between turns is ready, as it reads everywhere else; finished is one
 *  nobody can tell anything more. */
function stateWord(row: shape.LiveRow): shape.LiveRow["state"] | "ready" {
    return row.state === "finished" && row.live ? "ready" : row.state;
}

export function LiveScreen({ canRead }: { canRead: boolean }) {
    const t = useTranslations("polar");
    const [state, setState] = useState<string>(ALL);
    const [repo, setRepo] = useState<string>(ALL);
    const [agent, setAgent] = useState<string>(ALL);
    const [first, setFirst] = useState<shape.LivePage | null>(null);
    const [later, setLater] = useState<shape.LivePage[]>([]);
    const [failed, setFailed] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [tick, setTick] = useState(0);
    const [panes, setPanes] = useState<readonly { id: string; title: string }[]>([]);
    /** Below a wide screen the list and the panes take turns. */
    const [showPanes, setShowPanes] = useState(false);

    const query = useMemo(
        () => ({
            ...(state === ALL ? {} : { state }),
            ...(repo === ALL ? {} : { repo }),
            ...(agent === ALL ? {} : { agent })
        }),
        [state, repo, agent]
    );

    // A new filter starts the list again; a change on the stream keeps it.
    useEffect(() => {
        setFirst(null);
        setLater([]);
        setFailed(false);
    }, [query]);

    useEffect(() => {
        if (!canRead) return;
        const controller = new AbortController();
        readPoll<shape.LivePage>("/api/polar/live", query, controller.signal)
            .then((page) => {
                setFirst(page);
                setFailed(false);
            })
            .catch(() => {
                if (!controller.signal.aborted) setFailed(true);
            });
        return () => controller.abort();
    }, [canRead, query, tick]);

    const refresh = useCallback(() => setTick((n) => n + 1), []);

    const rows = useMemo(() => {
        const seen = new Set<string>();
        return [first, ...later]
            .flatMap((page) => page?.rows ?? [])
            .filter((row) => !seen.has(row.id) && Boolean(seen.add(row.id)));
    }, [first, later]);
    // The stream is opened again when the live sessions on screen change, so a
    // new one is followed too. A burst across many sessions is one read.
    const followed = rows
        .filter((row) => row.live)
        .map((row) => row.id)
        .sort()
        .join(",");
    useEffect(() => {
        if (!canRead) return;
        let pending: ReturnType<typeof setTimeout> | null = null;
        const source =
            typeof EventSource === "undefined"
                ? null
                : new EventSource("/api/polar/code/board/live");
        source?.addEventListener("change", () => {
            pending ??= setTimeout(() => {
                pending = null;
                refresh();
            }, REFRESH_MS);
        });
        return () => {
            source?.close();
            if (pending) clearTimeout(pending);
        };
    }, [canRead, followed, refresh]);
    useEffect(() => {
        if (!canRead) return;
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") refresh();
        }, SLOW_POLL_MS);
        return () => clearInterval(timer);
    }, [canRead, refresh]);
    const next = later.length > 0 ? later.at(-1)!.next : (first?.next ?? null);
    const loadMore = async () => {
        if (!next || loadingMore) return;
        setLoadingMore(true);
        try {
            const page = await readPoll<shape.LivePage>("/api/polar/live", { ...query, cursor: next });
            setLater((pages) => [...pages, page]);
        } catch {
            setFailed(true);
        } finally {
            setLoadingMore(false);
        }
    };

    const toggle = (row: shape.LiveRow) => {
        setShowPanes(true);
        setPanes((open) =>
            open.some((pane) => pane.id === row.id)
                ? open
                : [{ id: row.id, title: row.title }, ...open].slice(0, PANES_MOST)
        );
    };
    const close = (id: string) => setPanes((open) => open.filter((pane) => pane.id !== id));

    const agents = useMemo(
        () => [
            { value: ALL, label: t("board.allAgents") },
            ...AGENT_CLIS.map((cli) => ({
                value: cli.id,
                label: cli.label,
                icon: <AgentLogo id={cli.id} label={cli.label} className="size-4" />
            }))
        ],
        [t]
    );

    if (!canRead)
        return <ui.EmptyState icon={<Activity className="size-5" />} title={t("board.noAccess")} />;

    const panesShown = showPanes && panes.length > 0;
    return (
        <div className={`${PAGE_COLUMN} min-h-0 flex-1`}>
            <CodeScreenHeader icon={<Activity className="size-5" />} title={t("live.title")}>
                {panes.length > 0 ? (
                    <ui.Button
                        variant="outline"
                        size="sm"
                        className="lg:hidden [@media(pointer:coarse)]:h-11"
                        onClick={() => setShowPanes((on) => !on)}
                    >
                        {panesShown ? t("live.showList") : t("live.showOpen", { count: panes.length })}
                    </ui.Button>
                ) : null}
                <ui.Button
                    variant="ghost"
                    size="icon-sm"
                    className="[@media(pointer:coarse)]:size-11"
                    aria-label={t("live.refresh")}
                    title={t("live.refresh")}
                    onClick={refresh}
                >
                    <RefreshCw className="size-4" />
                </ui.Button>
            </CodeScreenHeader>
            <div className={ui.cn("flex min-w-0 flex-wrap gap-2", panesShown && "max-lg:hidden")}>
                <ui.Select
                    value={state}
                    onValueChange={setState}
                    options={[
                        { value: ALL, label: t("live.allStates") },
                        ...shape.LIVE_STATES.map((each) => ({
                            value: each,
                            label: t(`live.state.${each}`)
                        }))
                    ]}
                    aria-label={t("live.stateFilter")}
                />
                <PagedPicker<Option>
                    read={boardOptionsAction}
                    scope={{ kind: "repo" }}
                    cache="polar-board-repos"
                    value={repo}
                    onValueChange={setRepo}
                    fixed={[{ value: ALL, label: t("board.allRepos") }]}
                    placeholder={t("board.allRepos")}
                    searchPlaceholder={t("code.searchRepos")}
                    emptyText={t("code.noRepoMatch")}
                    aria-label={t("board.repoFilter")}
                />
                <ui.Select
                    searchable
                    value={agent}
                    onValueChange={setAgent}
                    options={agents}
                    aria-label={t("board.agentFilter")}
                />
            </div>
            {failed ? (
                <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                    <span>{t("live.loadFailed")}</span>
                    <ui.Button size="sm" variant="outline" onClick={refresh}>
                        {t("subagents.retry")}
                    </ui.Button>
                </div>
            ) : null}
            <div className="flex min-h-0 min-w-0 flex-1 gap-3">
                <div
                    className={ui.cn(
                        "flex min-h-0 min-w-0 flex-1 flex-col lg:flex-none",
                        panes.length > 0 ? "lg:w-80" : "lg:flex-1",
                        panesShown && "max-lg:hidden"
                    )}
                >
                    {!first && !failed ? (
                        <div className="flex flex-col gap-2" aria-busy>
                            {[0, 1, 2, 3, 4].map((row) => (
                                <ui.Skeleton key={row} className="h-16 w-full" />
                            ))}
                        </div>
                    ) : first && rows.length === 0 ? (
                        <ui.EmptyState
                            icon={<SearchX className="size-5" />}
                            title={t(Object.keys(query).length > 0 ? "live.noMatch" : "live.empty")}
                        />
                    ) : (
                        <Rows
                            rows={rows}
                            open={panes}
                            onPick={toggle}
                            more={next !== null}
                            loadingMore={loadingMore}
                            onMore={() => void loadMore()}
                        />
                    )}
                </div>
                {panes.length > 0 ? (
                    <div
                        className={ui.cn(
                            "flex min-h-0 min-w-0 flex-1 snap-x snap-mandatory gap-3 overflow-x-auto",
                            !panesShown && "max-lg:hidden"
                        )}
                    >
                        {panes.map((pane) => (
                            <LivePane
                                key={pane.id}
                                sessionId={pane.id}
                                title={pane.title}
                                tick={tick}
                                onClose={() => close(pane.id)}
                            />
                        ))}
                    </div>
                ) : null}
            </div>
        </div>
    );
}

function Rows({
    rows,
    open,
    onPick,
    more,
    loadingMore,
    onMore
}: {
    rows: readonly shape.LiveRow[];
    open: readonly { id: string }[];
    onPick: (row: shape.LiveRow) => void;
    more: boolean;
    loadingMore: boolean;
    onMore: () => void;
}) {
    const t = useTranslations("polar");
    const scroller = useRef<HTMLDivElement>(null);
    const virtual = useVirtualizer({
        count: rows.length,
        getScrollElement: () => scroller.current,
        estimateSize: () => ROW_HEIGHT,
        getItemKey: (index) => rows[index]!.id,
        overscan: 6
    });
    const now = useNow(rows.some((row) => row.endedAt === null));
    return (
        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <ul
                aria-label={t("live.title")}
                className="relative w-full"
                style={{ height: virtual.getTotalSize() }}
            >
                {virtual.getVirtualItems().map((item) => {
                    const row = rows[item.index]!;
                    return (
                        <li
                            key={item.key}
                            ref={virtual.measureElement}
                            data-index={item.index}
                            className="absolute inset-x-0 top-0 pb-1.5"
                            style={{ transform: `translateY(${item.start}px)` }}
                        >
                            <Row
                                row={row}
                                now={now}
                                current={open.some((pane) => pane.id === row.id)}
                                onPick={() => onPick(row)}
                            />
                        </li>
                    );
                })}
            </ul>
            {more ? (
                <ui.Button
                    variant="ghost"
                    size="sm"
                    className="w-full [@media(pointer:coarse)]:h-11"
                    disabled={loadingMore}
                    onClick={onMore}
                >
                    {t("live.more")}
                </ui.Button>
            ) : null}
        </div>
    );
}

function Row({
    row,
    now,
    current,
    onPick
}: {
    row: shape.LiveRow;
    now: number;
    current: boolean;
    onPick: () => void;
}) {
    const t = useTranslations("polar");
    const doing = row.asking
        ? t("code.permission.asks", { tool: row.asking })
        : (row.plan?.now ??
          (row.step
              ? toolLine(t, row.step.tool, row.step.running ? "running" : "done", row.step.input)
              : row.detail));
    const title = row.title || t("board.untitled");
    const facts = [
        row.repo || t("board.workspace"),
        row.agent,
        row.model,
        durationOf(t, Date.parse(row.startedAt), row.endedAt ? Date.parse(row.endedAt) : null, now)
    ]
        .filter(Boolean)
        .join(" · ");
    return (
        <button
            type="button"
            onClick={onPick}
            aria-pressed={current}
            className="flex w-full min-w-0 flex-col gap-0.5 rounded-lg border border-border bg-card p-2 text-start hover:bg-card-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring aria-pressed:border-primary"
        >
            <span className="flex min-w-0 items-center gap-2">
                <span aria-hidden className={ui.cn("size-2 shrink-0 rounded-full", DOT[row.state])} />
                <span className="sr-only">{t(`live.state.${stateWord(row)}`)}</span>
                <span className="min-w-0 flex-1 truncate text-sm font-medium" title={title}>
                    {title}
                </span>
                {row.added !== null && row.removed !== null ? (
                    <span className="shrink-0 text-xs tabular-nums">
                        <span className="text-success-ink">+{row.added}</span>{" "}
                        <span className="text-danger-ink">-{row.removed}</span>
                    </span>
                ) : null}
            </span>
            <span className="truncate text-xs text-foreground-muted" title={doing}>
                {doing || t(`live.state.${stateWord(row)}`)}
            </span>
            <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                <span className="min-w-0 flex-1 truncate tabular-nums" title={facts}>
                    {facts}
                </span>
                {row.subagentsRunning > 0 ? (
                    <span
                        className="inline-flex shrink-0 items-center gap-0.5 tabular-nums"
                        title={t("subagents.panelRunning", { count: row.subagentsRunning })}
                    >
                        <Bot className="size-3" aria-hidden />
                        {row.subagentsRunning}
                    </span>
                ) : null}
                {row.plan ? (
                    <span
                        className="shrink-0 tabular-nums"
                        title={t("code.todos.done", { done: row.plan.done, total: row.plan.total })}
                    >
                        {row.plan.done}/{row.plan.total}
                    </span>
                ) : null}
            </span>
        </button>
    );
}
