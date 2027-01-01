"use client";

/**
 * A project's traces: what one request did, across every service that had a part in it,
 * as a waterfall whose rows open to show what each step reported about itself.
 */

import Link from "next/link";
import * as polls from "./telemetry-polls";
import { useDebounced } from "@/components/use-debounced";
import { runAction } from "@/lib/run-action";
import { useCursorList } from "./use-cursor-list";
import { formatMs } from "@/lib/telemetry/performance";
import { useVirtualizer } from "@tanstack/react-virtual";
import { RelativeTime } from "@/components/relative-time";
import { CopyButton } from "@/components/copy-button";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { layOut, visibleRows, type TraceRow } from "@/lib/telemetry/traces";
import type { TraceDetail, TraceListRow } from "@/lib/telemetry/trace-store";
import { ArrowLeft, Bug, ChevronDown, ChevronRight, Waypoints } from "lucide-react";
import { Button, Checkbox, EmptyState, Input, Select, Skeleton, cn } from "@polaris/ui";

const ROW = 56;
const SPAN_ROW = 30;
const SORTS = ["recent", "slowest"] as const;

export function TraceList({
    projectId,
    readOnly,
    hrefFor,
    clientHref
}: {
    projectId: string;
    readOnly: boolean;
    hrefFor: (traceId: string) => string;
    clientHref: string;
}) {
    const t = useTranslations("telemetry");
    const [typed, setTyped] = useState("");
    const query = useDebounced(typed.trim(), 250);
    const [failed, setFailed] = useState(false);
    const [sort, setSort] = useState<(typeof SORTS)[number]>("recent");
    const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
    const list = useCursorList<TraceListRow>(
        (cursor, signal) => polls.telemetryTraces({ projectId, cursor, query, failed, sort }, signal),
        `${projectId}|${sort}|${failed}|${query}`,
        undefined,
        "telemetry.traces"
    );
    const rows = list.items;
    const virtualizer = useVirtualizer({
        count: rows?.length ?? 0,
        getScrollElement: () => scroller,
        estimateSize: () => ROW,
        overscan: 8,
        initialRect: { width: 800, height: ROW * 8 }
    });
    const items = virtualizer.getVirtualItems();
    const lastIndex = items[items.length - 1]?.index ?? -1;
    useEffect(() => {
        if (rows && list.more && !list.paging && lastIndex >= rows.length - 8) list.loadMore();
    }, [rows, list, lastIndex]);
    const longest = useMemo(() => Math.max(1, ...(rows ?? []).map((row) => row.durationMs)), [rows]);
    const filtered = failed || query !== "";

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Input
                    value={typed}
                    onChange={(event) => setTyped(event.target.value)}
                    placeholder={t("traces.search")}
                    aria-label={t("traces.search")}
                    className="min-w-0 flex-1 basis-48 sm:max-w-sm"
                />
                <Select
                    value={sort}
                    onValueChange={(value) => setSort(value === "slowest" ? "slowest" : "recent")}
                    className="w-40"
                    aria-label={t("traces.sort")}
                    options={SORTS.map((value) => ({ value, label: t(`traces.${value}`) }))}
                />
                <label className="flex items-center gap-2 text-sm">
                    <Checkbox checked={failed} onChange={(event) => setFailed(event.target.checked)} />
                    {t("traces.failedOnly")}
                </label>
            </div>
            {list.error && (
                <p role="alert" className="text-sm text-danger">
                    {list.error}
                </p>
            )}
            {rows === null ? (
                <div className="flex flex-col divide-y divide-border rounded-lg border border-border" aria-busy="true">
                    {Array.from({ length: 6 }, (_, at) => (
                        <div key={at} className="flex items-center gap-3 px-3 py-4">
                            <Skeleton className="h-3.5 flex-1" />
                            <Skeleton className="h-3 w-24" />
                        </div>
                    ))}
                </div>
            ) : rows.length === 0 ? (
                <EmptyState
                    icon={<Waypoints />}
                    title={filtered ? t("traces.noMatch") : t("traces.none")}
                    description={filtered ? t("traces.noMatchHint") : t("traces.noneHint")}
                    action={
                        filtered || readOnly ? undefined : (
                            <Button variant="outline" size="sm" asChild>
                                <Link href={clientHref}>{t("traces.connect")}</Link>
                            </Button>
                        )
                    }
                />
            ) : (
                <div className="overflow-hidden rounded-lg border border-border">
                    <div ref={setScroller} className="max-h-[calc(100dvh-20rem)] min-h-40 overflow-y-auto overscroll-contain">
                        <ul className="relative" style={{ height: virtualizer.getTotalSize() }}>
                            {items.map((item) => {
                                const row = rows[item.index]!;
                                return (
                                    <li
                                        key={row.id}
                                        className="absolute inset-x-0 border-b border-border"
                                        style={{ transform: `translateY(${item.start}px)`, height: ROW }}
                                    >
                                        <Link
                                            href={hrefFor(row.traceId)}
                                            className="flex h-full min-w-0 items-center gap-3 px-3 transition-colors hover:bg-muted"
                                        >
                                            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                                <span className="truncate text-sm font-medium" title={row.name}>
                                                    {row.name}
                                                </span>
                                                <span className="truncate text-xs text-muted-foreground">
                                                    {[row.service, row.environment, t("traces.steps", { count: row.spanCount })]
                                                        .filter(Boolean)
                                                        .join(" - ")}
                                                </span>
                                            </span>
                                            {row.errorCount > 0 && (
                                                <span className="shrink-0 text-xs font-medium text-danger">
                                                    {t("traces.errors", { count: row.errorCount })}
                                                </span>
                                            )}
                                            <span className="hidden h-1.5 w-28 shrink-0 overflow-hidden rounded-full bg-muted sm:block">
                                                <span
                                                    className={cn("block h-full rounded-full", row.errorCount > 0 ? "bg-danger" : "bg-primary")}
                                                    style={{ width: `${Math.max(2, (row.durationMs / longest) * 100)}%` }}
                                                />
                                            </span>
                                            <span className="w-16 shrink-0 text-end text-sm tabular-nums">{formatMs(row.durationMs)}</span>
                                            <span className="hidden w-24 shrink-0 text-end text-xs text-muted-foreground sm:block">
                                                <RelativeTime iso={row.startedAt} />
                                            </span>
                                        </Link>
                                    </li>
                                );
                            })}
                        </ul>
                    </div>
                </div>
            )}
        </div>
    );
}

export function TraceView({
    projectId,
    traceId,
    backHref,
    eventHref
}: {
    projectId: string;
    traceId: string;
    backHref: string;
    eventHref: (eventId: string) => string;
}) {
    const t = useTranslations("telemetry");
    const [trace, setTrace] = useState<TraceDetail | null>(null);
    const [error, setError] = useState("");
    useEffect(() => {
        const reading = new AbortController();
        setTrace(null);
        setError("");
        void runAction(() => polls.telemetryTrace({ projectId, traceId }, reading.signal), setError).then((result) => {
            if (reading.signal.aborted || !result) return;
            if (result.trace) setTrace(result.trace);
            else setError(result.error ?? "");
        });
        return () => reading.abort();
    }, [projectId, traceId]);

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <Link
                href={backHref}
                className="inline-flex items-center gap-1.5 self-start text-sm text-muted-foreground hover:text-foreground"
            >
                <ArrowLeft className="size-4" aria-hidden="true" />
                {t("traces.back")}
            </Link>
            {error && (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            )}
            {!trace && !error && (
                <div className="flex flex-col gap-3" aria-busy="true">
                    <Skeleton className="h-6 w-72 max-w-full" />
                    <Skeleton className="h-64 w-full" />
                </div>
            )}
            {trace && (
                <>
                    <header className="flex min-w-0 flex-col gap-1">
                        <h2 className="break-words text-base font-semibold">{trace.name}</h2>
                        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                            <span className="font-medium tabular-nums text-foreground">{formatMs(trace.durationMs)}</span>
                            <RelativeTime iso={trace.startedAt} />
                            {[trace.service, trace.environment, trace.release].filter(Boolean).map((fact) => (
                                <span key={fact} className="max-w-full truncate">
                                    {fact}
                                </span>
                            ))}
                            <span className="inline-flex min-w-0 items-center gap-1">
                                <code className="truncate font-mono">{trace.traceId}</code>
                                <CopyButton value={trace.traceId} label={t("traces.copyId")} />
                            </span>
                        </p>
                    </header>
                    {trace.events.length > 0 && (
                        <ul className="flex flex-col divide-y divide-border rounded-lg border border-danger-edge">
                            {trace.events.map((event) => (
                                <li key={event.id}>
                                    <Link href={eventHref(event.id)} className="flex min-w-0 items-center gap-2 px-3 py-2 text-sm hover:bg-muted">
                                        <Bug className="size-4 shrink-0 text-danger" aria-hidden="true" />
                                        <span className="min-w-0 truncate" title={event.message}>
                                            {event.message}
                                        </span>
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    )}
                    <TraceWaterfall trace={trace} />
                </>
            )}
        </div>
    );
}

export function TraceWaterfall({ trace }: { trace: Pick<TraceDetail, "spans"> }) {
    const t = useTranslations("telemetry");
    const rows = useMemo(() => layOut(trace.spans), [trace.spans]);
    const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
    const [open, setOpen] = useState<string | null>(null);
    const shown = useMemo(() => visibleRows(rows, folded), [rows, folded]);
    const total = Math.max(1, ...rows.map((row) => row.offsetMs + row.durationMs));
    const manyServices = new Set(rows.map((row) => row.service)).size > 1;
    const scroller = useRef<HTMLDivElement | null>(null);
    const virtualizer = useVirtualizer({
        count: shown.length,
        getScrollElement: () => scroller.current,
        estimateSize: () => SPAN_ROW,
        getItemKey: (at) => shown[at]!.id,
        overscan: 12,
        initialRect: { width: 800, height: SPAN_ROW * 20 }
    });
    const fold = (id: string) =>
        setFolded((held) => {
            const next = new Set(held);
            if (!next.delete(id)) next.add(id);
            return next;
        });

    return (
        <div className="overflow-hidden rounded-lg border border-border">
            <div className="flex justify-between gap-2 border-b border-border bg-surface px-3 py-1.5 text-xs text-muted-foreground">
                <span>{t("traces.steps", { count: rows.length })}</span>
                <span className="tabular-nums">{formatMs(total)}</span>
            </div>
            <div ref={scroller} className="max-h-[calc(100dvh-18rem)] min-h-24 overflow-y-auto overscroll-contain">
                <ol className="relative" style={{ height: virtualizer.getTotalSize() }}>
                    {virtualizer.getVirtualItems().map((item) => {
                        const row = shown[item.index]!;
                        const opened = open === row.id;
                        return (
                            <li
                                key={item.key}
                                data-index={item.index}
                                ref={virtualizer.measureElement}
                                className="absolute inset-x-0"
                                style={{ transform: `translateY(${item.start}px)` }}
                            >
                                <div className={cn("grid min-h-[30px] min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-2 px-2 hover:bg-muted/60", opened && "bg-muted/60")}>
                                    <div className="flex min-w-0 items-center gap-1" style={{ paddingInlineStart: Math.min(row.depth, 12) * 12 }}>
                                        {row.under > 0 ? (
                                            <button
                                                type="button"
                                                onClick={() => fold(row.id)}
                                                aria-expanded={!folded.has(row.id)}
                                                aria-label={t("traces.fold", { name: row.name })}
                                                className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                                            >
                                                {folded.has(row.id) ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                                            </button>
                                        ) : (
                                            <span className="size-6 shrink-0" aria-hidden="true" />
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => setOpen(opened ? null : row.id)}
                                            aria-expanded={opened}
                                            className="min-w-0 flex-1 truncate py-1 text-start text-xs"
                                            title={row.name}
                                        >
                                            <span className={cn("font-medium", row.failed && "text-danger")}>{row.name}</span>
                                            {manyServices && row.service && <span className="ms-1.5 text-muted-foreground">{row.service}</span>}
                                            {folded.has(row.id) && <span className="ms-1.5 text-muted-foreground">+{row.under}</span>}
                                        </button>
                                    </div>
                                    <Bar row={row} total={total} />
                                </div>
                                {opened && <SpanFacts row={row} />}
                            </li>
                        );
                    })}
                </ol>
            </div>
        </div>
    );
}

function Bar({ row, total }: { row: TraceRow; total: number }) {
    const from = Math.min((row.offsetMs / total) * 100, 99.5);
    const width = Math.min(Math.max(0.5, (row.durationMs / total) * 100), 100 - from);
    // The length is written after the bar, or before it, or in it: wherever it fits.
    const place = from + width <= 75 ? "after" : from >= 25 ? "before" : "inside";
    const length = formatMs(row.durationMs);
    return (
        <span className="relative block h-5 min-w-0 text-[11px] tabular-nums">
            <span
                className={cn(
                    "absolute inset-y-0.5 flex items-center justify-end rounded-sm px-1 text-primary-foreground",
                    row.failed ? "bg-danger" : "bg-primary",
                    place !== "inside" && "px-0"
                )}
                style={{ insetInlineStart: `${from}%`, width: `${width}%` }}
            >
                {place === "inside" && length}
            </span>
            {place !== "inside" && (
                <span
                    className="absolute inset-y-0 flex items-center whitespace-nowrap px-1 text-muted-foreground"
                    style={place === "after" ? { insetInlineStart: `${from + width}%` } : { insetInlineEnd: `${100 - from}%` }}
                >
                    {length}
                </span>
            )}
        </span>
    );
}

function SpanFacts({ row }: { row: TraceRow }) {
    const t = useTranslations("telemetry");
    const facts: [string, string][] = [
        [t("traces.startedAfter"), formatMs(row.offsetMs)],
        [t("traces.took"), formatMs(row.durationMs)],
        ...(row.service ? [[t("traces.service"), row.service] as [string, string]] : []),
        ...Object.entries(row.attributes).sort(([a], [b]) => a.localeCompare(b))
    ];
    return (
        <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3 gap-y-1 border-y border-border bg-surface px-4 py-2 text-xs">
            {facts.map(([name, value]) => (
                <div key={name} className="contents">
                    <dt className="break-words text-muted-foreground">{name}</dt>
                    <dd className="whitespace-pre-wrap break-words font-mono">{value}</dd>
                </div>
            ))}
        </dl>
    );
}
