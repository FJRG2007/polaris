"use client";

/**
 * A router's log, read again every few seconds while the page is in view, and
 * what Polaris itself changed on that router with how each change went.
 */

import * as ui from "@polaris/ui";
import * as reads from "../reads";
import { ReadFailure } from "../read-failure";
import { useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { LogEntry, LogSeverity } from "@/lib/router/equipment/system";

/** How often an open log asks again; the server shares one read between screens. */
const POLL_MS = 5_000;
const ALL = "all";

/** The refusals a failed apply can end with that have a sentence of their own. */
const FAILURES = ["unconfirmed", "unreachable", "rejected", "auth", "forbidden"] as const;

const TONE: Record<LogSeverity, string> = {
    critical: "text-danger",
    error: "text-danger",
    warning: "text-warning",
    info: "text-muted-foreground",
    debug: "text-muted-foreground"
};

type View = "router" | "polaris";

export function LogPanel({ routerId }: { routerId: string }) {
    const t = useTranslations("router");
    const [view, setView] = useState<View>("router");
    return (
        <section className="flex min-w-0 flex-col gap-2">
            <ui.SegmentedControl<View>
                size="sm"
                aria-label={t("equipment.log.source")}
                value={view}
                onValueChange={setView}
                options={[
                    { value: "router", label: t("equipment.log.router") },
                    { value: "polaris", label: t("equipment.log.polaris") }
                ]}
            />
            {view === "router" ? (
                <RouterLog routerId={routerId} />
            ) : (
                <PolarisLog routerId={routerId} />
            )}
        </section>
    );
}

/** Asks again on a timer, but never while nobody is looking. */
function usePolling(poll: () => void) {
    useEffect(() => {
        const timer = setInterval(() => {
            if (!document.hidden) poll();
        }, POLL_MS);
        return () => clearInterval(timer);
    }, [poll]);
}

function RouterLog({ routerId }: { routerId: string }) {
    const t = useTranslations("router");
    const [topic, setTopic] = useState(ALL);
    const [typed, setTyped] = useState("");
    const [search, setSearch] = useState("");
    const [topics, setTopics] = useState<readonly string[]>([]);
    useEffect(() => {
        const timer = setTimeout(() => setSearch(typed.trim()), 300);
        return () => clearTimeout(timer);
    }, [typed]);
    const read = useVpnRead(
        `router:log:${routerId}:${topic}:${search}`,
        () => reads.readLogAction({ routerId, topic: topic === ALL ? null : topic, search }),
        t("errors.generic")
    );
    usePolling(read.poll);
    const page = read.data?.page ?? null;
    // Every topic seen in the unfiltered log stays pickable once filtered.
    useEffect(() => {
        if (topic === ALL && !search && page) setTopics(page.topics);
    }, [topic, search, page]);

    return (
        <>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <ui.Select
                    className="w-44 max-w-full"
                    aria-label={t("equipment.log.topic")}
                    value={topic}
                    onValueChange={setTopic}
                    options={[
                        { value: ALL, label: t("equipment.log.allTopics") },
                        ...topics.map((one) => ({ value: one, label: one }))
                    ]}
                />
                <ui.Input
                    className="min-w-40 flex-1"
                    aria-label={t("equipment.log.search")}
                    placeholder={t("equipment.log.search")}
                    maxLength={100}
                    value={typed}
                    onChange={(event) => setTyped(event.target.value)}
                />
            </div>
            <ReadFailure error={read.error} onRetry={read.reload} />
            {page === null ? (
                read.error ? null : (
                    <ui.Skeleton className="h-96 w-full" />
                )
            ) : page.entries.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                    {topic === ALL && !search
                        ? t("equipment.log.empty")
                        : t("equipment.log.noMatch")}
                </p>
            ) : (
                <>
                    <Lines entries={page.entries} />
                    {page.more ? (
                        <p className="text-xs text-muted-foreground">
                            {t("equipment.log.truncated", { count: page.entries.length })}
                        </p>
                    ) : null}
                </>
            )}
        </>
    );
}

/** Only the lines in view are drawn. */
function Lines({ entries }: { entries: readonly LogEntry[] }) {
    const t = useTranslations("router");
    const scroll = useRef<HTMLDivElement>(null);
    const list = useVirtualizer({
        count: entries.length,
        getScrollElement: () => scroll.current,
        estimateSize: () => 48,
        getItemKey: (index) => entries[index]!.id,
        overscan: 8,
        initialRect: { width: 800, height: 480 }
    });
    return (
        <div
            ref={scroll}
            className="max-h-[30rem] min-w-0 overflow-y-auto overscroll-contain rounded-md border border-border"
        >
            <ul className="relative w-full" style={{ height: list.getTotalSize() }}>
                {list.getVirtualItems().map((item) => {
                    const entry = entries[item.index]!;
                    return (
                        <li
                            key={item.key}
                            ref={list.measureElement}
                            data-index={item.index}
                            className="absolute start-0 top-0 flex w-full min-w-0 items-start gap-2 border-b border-border px-2 py-1.5"
                            style={{ transform: `translateY(${item.start}px)` }}
                        >
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <div className="flex min-w-0 flex-wrap gap-x-2 text-xs">
                                    <span className="font-mono tabular-nums text-muted-foreground">
                                        {entry.time}
                                    </span>
                                    <span className={ui.cn("font-medium", TONE[entry.severity])}>
                                        {t(`equipment.log.severity.${entry.severity}`)}
                                    </span>
                                    <span
                                        className="min-w-0 truncate text-muted-foreground"
                                        title={entry.topics.join(", ")}
                                    >
                                        {entry.topics.join(", ")}
                                    </span>
                                </div>
                                <span className="min-w-0 break-words text-sm">{entry.message}</span>
                            </div>
                            <ui.CopyButton
                                value={`${entry.time} ${entry.topics.join(",")} ${entry.message}`}
                                label={t("equipment.log.copy", { time: entry.time })}
                            />
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}

function PolarisLog({ routerId }: { routerId: string }) {
    const t = useTranslations("router");
    const format = useDisplayFormat();
    const read = useVpnRead(
        `router:actions:${routerId}`,
        () => reads.readRouterActionsAction({ routerId }),
        t("errors.generic")
    );
    usePolling(read.poll);
    const rows = read.data?.actions ?? null;
    const outcome = (failure: string) => {
        const known = FAILURES.find((one) => one === failure);
        return known ? t(`equipment.log.failures.${known}`) : t("equipment.log.failed");
    };
    return (
        <>
            <ReadFailure error={read.error} onRetry={read.reload} />
            {rows === null ? (
                read.error ? null : (
                    <ui.Skeleton className="h-40 w-full" />
                )
            ) : rows.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("equipment.log.noActions")}</p>
            ) : (
                <ul className="flex max-h-[30rem] min-w-0 flex-col overflow-y-auto overscroll-contain rounded-md border border-border">
                    {rows.map((row) => (
                        <li
                            key={row.id}
                            className="flex min-w-0 flex-wrap items-baseline gap-x-3 border-b border-border px-2 py-1.5 last:border-b-0"
                        >
                            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                                {format.dateTime(row.at)}
                            </span>
                            <span className="min-w-0 flex-1 basis-40 break-words text-sm">
                                {row.summary}
                            </span>
                            <span
                                className={ui.cn(
                                    "min-w-0 break-words text-xs",
                                    row.failure ? "text-danger" : "text-muted-foreground"
                                )}
                            >
                                {row.failure ? outcome(row.failure) : t("equipment.log.applied")}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
        </>
    );
}
