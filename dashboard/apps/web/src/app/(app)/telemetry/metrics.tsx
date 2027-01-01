"use client";

/**
 * The metrics an application sends of its own: the charts somebody kept, every metric
 * there is, and one of them split and narrowed by its labels. A kept chart can carry a
 * limit that tells the project's people when it is passed.
 */

import Link from "next/link";
import * as polls from "./telemetry-polls";
import * as actions from "./metric-actions";
import { runAction } from "@/lib/run-action";
import { useSearchParams } from "next/navigation";
import { useDebounced } from "@/components/use-debounced";
import { useCursorList } from "./use-cursor-list";
import type { NamespaceKey } from "@/lib/i18n/types";
import * as charts from "@/lib/telemetry/metric-charts";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useMemo, useState } from "react";
import { formatMeasure, MEASURES } from "@/lib/telemetry/metric-measures";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import type { MetricAnswer, MetricDetail, MetricRow } from "@/lib/telemetry/metric-store";
import { ArrowLeft, BellRing, ChartLine, MoreHorizontal, Pencil, Plus, Trash2, X } from "lucide-react";
import {
    AsyncSelect,
    Badge,
    Button,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    EmptyState,
    Input,
    MultiSeriesChart,
    SegmentedControl,
    Select,
    Skeleton,
    Switch
} from "@polaris/ui";

type Key = NamespaceKey<"telemetry">;
const ROW = 56;
const REFRESH_MS = 60_000;
/** Select has no empty value of its own. */
const NONE = "\u0000";

const RANGES = charts.RANGE_KEYS.map((value) => ({ value, label: value }));

/** A chart's numbers, read again every minute while somebody looks. What was read stays
 *  drawn while the next arrives. */
function useAnswer(projectId: string, query: charts.ChartQuery, range: charts.ChartRange) {
    const [answer, setAnswer] = useState<MetricAnswer | null>(null);
    const [error, setError] = useState("");
    const asked = JSON.stringify({ projectId, query, range });
    useEffect(() => {
        const reading = new AbortController();
        const read = async () => {
            if (document.hidden) return;
            const result = await polls
                .telemetryMetricChart(JSON.parse(asked) as object, reading.signal)
                .catch(() => null);
            if (reading.signal.aborted) return;
            if (result?.data) setAnswer(result.data);
            setError(result?.error ?? "");
        };
        void read();
        const timer = setInterval(() => void read(), REFRESH_MS);
        return () => {
            reading.abort();
            clearInterval(timer);
        };
    }, [asked]);
    return { answer, error };
}

function MetricChart({
    label,
    answer,
    error,
    height
}: {
    label: string;
    answer: MetricAnswer | null;
    error: string;
    height?: number;
}) {
    const t = useTranslations("telemetry");
    const locale = useLocale();
    if (!answer)
        return error ? (
            <p role="alert" className="text-sm text-danger">
                {error}
            </p>
        ) : (
            <Skeleton className="h-44 w-full" />
        );
    const peak = Math.max(
        0,
        ...answer.lines.flatMap((line) => line.points.map((point) => point.v ?? 0))
    );
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <MultiSeriesChart
                label={label}
                from={answer.from}
                to={answer.to}
                // Without it a chart of thousandths is drawn against one.
                max={peak > 0 ? peak * 1.15 : 1}
                height={height}
                format={(value) => formatMeasure(value, answer.unit, locale)}
                series={answer.lines.map((line) => ({
                    key: line.label,
                    label: line.label || (answer.lines.length > 1 ? t("metrics.noLabel") : label),
                    points: [...line.points]
                }))}
            />
            {answer.of > answer.lines.length && (
                <p className="text-xs text-muted-foreground">
                    {t("metrics.moreLines", { shown: answer.lines.length, count: answer.of })}
                </p>
            )}
        </div>
    );
}

// --- the section ------------------------------------------------------------------

export function MetricsHome({
    projectId,
    readOnly,
    hrefFor,
    clientHref
}: {
    projectId: string;
    readOnly: boolean;
    hrefFor: (metric: string) => string;
    clientHref: string;
}) {
    const t = useTranslations("telemetry");
    const [range, setRange] = useState<charts.ChartRange>("1d");
    const [kept, setKept] = useState<readonly charts.ChartView[] | null>(null);
    const [error, setError] = useState("");
    const [editing, setEditing] = useState<charts.ChartView | null>(null);
    const [removing, setRemoving] = useState<charts.ChartView | null>(null);

    const load = useCallback(async () => {
        const result = await polls.telemetryCharts({ projectId }).catch(() => null);
        setError(result?.error ?? (result ? "" : t("metrics.failed")));
        setKept((held) => result?.data ?? held ?? []);
    }, [projectId, t]);
    useEffect(() => void load(), [load]);

    const boards = useMemo(() => {
        const grouped = new Map<string, charts.ChartView[]>();
        for (const chart of kept ?? [])
            grouped.set(chart.board, [...(grouped.get(chart.board) ?? []), chart]);
        return [...grouped].sort(([a], [b]) => a.localeCompare(b));
    }, [kept]);

    const remove = async (chart: charts.ChartView) => {
        setRemoving(null);
        setKept((held) => held?.filter((one) => one.id !== chart.id) ?? null);
        const result = await runAction(
            () => actions.deleteChartAction({ projectId, chartId: chart.id }),
            setError
        );
        if (!result || result.error) {
            await load();
            if (result?.error) setError(result.error);
        }
    };

    return (
        <div className="flex min-w-0 flex-col gap-6">
            {error && (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            )}
            {boards.length > 0 && (
                <SegmentedControl
                    value={range}
                    onValueChange={setRange}
                    options={RANGES}
                    size="sm"
                    className="self-start"
                    aria-label={t("metrics.range")}
                />
            )}
            {boards.map(([board, rows]) => (
                <section key={board} className="flex min-w-0 flex-col gap-3">
                    <h3 className="truncate text-sm font-medium" title={board}>
                        {board || t("metrics.charts")}
                    </h3>
                    <ul className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
                        {rows.map((chart) => (
                            <li key={chart.id} className="min-w-0">
                                <KeptChart
                                    projectId={projectId}
                                    chart={chart}
                                    range={range}
                                    href={`${hrefFor(chart.query.metric)}?chart=${chart.id}`}
                                    onEdit={readOnly ? undefined : () => setEditing(chart)}
                                    onRemove={readOnly ? undefined : () => setRemoving(chart)}
                                />
                            </li>
                        ))}
                    </ul>
                </section>
            ))}
            <MetricList
                projectId={projectId}
                readOnly={readOnly}
                hrefFor={hrefFor}
                clientHref={clientHref}
                heading={boards.length > 0}
            />
            {editing && (
                <ChartDialog
                    projectId={projectId}
                    chart={editing}
                    query={editing.query}
                    onClose={() => setEditing(null)}
                    onSaved={() => void load()}
                />
            )}
            <ConfirmDeleteDialog
                open={removing !== null}
                onOpenChange={(open) => !open && setRemoving(null)}
                name={removing?.name ?? ""}
                kind="chart"
                requireTyping={false}
                title={t("metrics.deleteTitle")}
                confirmLabel={t("metrics.delete")}
                description={t("metrics.deleteBody")}
                onConfirm={() => {
                    if (removing) void remove(removing);
                }}
            />
        </div>
    );
}

function KeptChart({
    projectId,
    chart,
    range,
    href,
    onEdit,
    onRemove
}: {
    projectId: string;
    chart: charts.ChartView;
    range: charts.ChartRange;
    href: string;
    onEdit?: () => void;
    onRemove?: () => void;
}) {
    const t = useTranslations("telemetry");
    const { answer, error } = useAnswer(projectId, chart.query, range);
    return (
        <article className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 items-center gap-2">
                <Link href={href} className="min-w-0 truncate text-sm hover:underline" title={chart.name}>
                    {chart.name}
                </Link>
                {chart.alertingSince ? (
                    <Badge variant="danger">{t("metrics.past")}</Badge>
                ) : (
                    chart.alert && (
                        <BellRing
                            className="size-3.5 shrink-0 text-muted-foreground"
                            aria-label={t("metrics.watched")}
                        />
                    )
                )}
                {onEdit && onRemove && (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="ghost"
                                size="icon"
                                className="ms-auto shrink-0"
                                aria-label={t("metrics.chartMenu", { name: chart.name })}
                            >
                                <MoreHorizontal className="size-4" />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={onEdit}>
                                <Pencil className="size-4" /> {t("metrics.edit")}
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={onRemove} className="text-danger">
                                <Trash2 className="size-4" /> {t("metrics.delete")}
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                )}
            </div>
            <MetricChart label={chart.query.metric} answer={answer} error={error} />
        </article>
    );
}

function MetricList({
    projectId,
    readOnly,
    hrefFor,
    clientHref,
    heading
}: {
    projectId: string;
    readOnly: boolean;
    hrefFor: (metric: string) => string;
    clientHref: string;
    heading: boolean;
}) {
    const t = useTranslations("telemetry");
    const [typed, setTyped] = useState("");
    const query = useDebounced(typed.trim(), 250);
    const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
    const list = useCursorList<MetricRow>(
        (cursor, signal) => polls.telemetryMetrics({ projectId, cursor, query }, signal),
        `${projectId}|${query}`,
        undefined,
        "telemetry.metrics"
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

    if (rows?.length === 0 && !query && !typed)
        return (
            <EmptyState
                icon={<ChartLine />}
                title={t("metrics.none")}
                description={t("metrics.noneHint")}
                action={
                    readOnly ? undefined : (
                        <Button variant="outline" size="sm" asChild>
                            <Link href={clientHref}>{t("traces.connect")}</Link>
                        </Button>
                    )
                }
            />
        );
    return (
        <section className="flex min-w-0 flex-col gap-3">
            {heading && <h3 className="text-sm font-medium">{t("metrics.all")}</h3>}
            <Input
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                placeholder={t("metrics.search")}
                aria-label={t("metrics.search")}
                className="sm:max-w-sm"
            />
            {list.error && (
                <p role="alert" className="text-sm text-danger">
                    {list.error}
                </p>
            )}
            {rows === null ? (
                <div
                    className="flex flex-col divide-y divide-border rounded-lg border border-border"
                    aria-busy="true"
                >
                    {Array.from({ length: 6 }, (_, at) => (
                        <div key={at} className="flex items-center gap-3 px-3 py-4">
                            <Skeleton className="h-3.5 flex-1" />
                            <Skeleton className="h-3 w-24" />
                        </div>
                    ))}
                </div>
            ) : rows.length === 0 ? (
                <EmptyState
                    icon={<ChartLine />}
                    title={t("traces.noMatch")}
                    description={t("metrics.noMatchHint")}
                />
            ) : (
                <div className="overflow-hidden rounded-lg border border-border">
                    <div
                        ref={setScroller}
                        className="max-h-[calc(100dvh-20rem)] min-h-40 overflow-y-auto overscroll-contain"
                    >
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
                                            href={hrefFor(row.name)}
                                            className="flex h-full min-w-0 items-center gap-3 px-3 transition-colors hover:bg-muted"
                                        >
                                            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                                <span
                                                    className="truncate text-sm font-medium"
                                                    title={row.name}
                                                >
                                                    {row.name}
                                                </span>
                                                <span
                                                    className="truncate text-xs text-muted-foreground"
                                                    title={row.description}
                                                >
                                                    {row.description}
                                                </span>
                                            </span>
                                            <span className="shrink-0 text-xs text-muted-foreground">
                                                {t(`metrics.kind.${row.kind}` as Key)}
                                            </span>
                                        </Link>
                                    </li>
                                );
                            })}
                        </ul>
                    </div>
                </div>
            )}
        </section>
    );
}

// --- one metric --------------------------------------------------------------------

export function MetricExplorer({
    projectId,
    name,
    readOnly,
    backHref
}: {
    projectId: string;
    name: string;
    readOnly: boolean;
    backHref: string;
}) {
    const t = useTranslations("telemetry");
    // The kept chart it was opened from, whose question it begins with.
    const chartId = useSearchParams().get("chart");
    const [metric, setMetric] = useState<MetricDetail | null>(null);
    const [error, setError] = useState("");
    const [kept, setKept] = useState<charts.ChartView | null>(null);
    const [range, setRange] = useState<charts.ChartRange>("1d");
    const [query, setQuery] = useState<charts.ChartQuery>({ metric: name, measure: null, by: null, where: [] });
    const [saving, setSaving] = useState(false);
    const [said, setSaid] = useState("");

    useEffect(() => {
        const reading = new AbortController();
        setMetric(null);
        setError("");
        setKept(null);
        setQuery({ metric: name, measure: null, by: null, where: [] });
        void Promise.all([
            polls.telemetryMetric({ projectId, name }, reading.signal),
            chartId ? polls.telemetryCharts({ projectId }, reading.signal) : null
        ]).then(
            ([result, held]) => {
                if (reading.signal.aborted) return;
                const chart = held?.data?.find((one) => one.id === chartId);
                if (chart) {
                    setKept(chart);
                    setQuery(chart.query);
                }
                if (result.data) setMetric(result.data);
                else setError(result.error ?? t("metrics.failed"));
            },
            () => {
                if (!reading.signal.aborted) setError(t("metrics.failed"));
            }
        );
        return () => reading.abort();
    }, [projectId, name, chartId, t]);

    const back = (
        <Link
            href={backHref}
            className="inline-flex items-center gap-1.5 self-start text-sm text-muted-foreground hover:text-foreground"
        >
            <ArrowLeft className="size-4 rtl:rotate-180" aria-hidden="true" />
            {t("metrics.back")}
        </Link>
    );
    return (
        <div className="flex min-w-0 flex-col gap-4">
            {back}
            <header className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-1 basis-60 flex-col gap-1">
                    <h2 className="break-words text-base font-semibold">{kept?.name ?? name}</h2>
                    {metric?.description && (
                        <p className="text-sm text-muted-foreground">{metric.description}</p>
                    )}
                </div>
                {metric && !readOnly && (
                    <Button size="sm" onClick={() => setSaving(true)}>
                        {kept ? <Pencil className="size-4" /> : <Plus className="size-4" />}
                        {kept ? t("metrics.saveChanges") : t("metrics.keep")}
                    </Button>
                )}
            </header>
            {error && (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            )}
            {!metric && !error && (
                <div className="flex flex-col gap-3" aria-busy="true">
                    <Skeleton className="h-9 w-96 max-w-full" />
                    <Skeleton className="h-64 w-full" />
                </div>
            )}
            {metric && (
                <>
                    <Question metric={metric} query={query} onChange={setQuery} />
                    <SegmentedControl
                        value={range}
                        onValueChange={setRange}
                        options={RANGES}
                        size="sm"
                        className="self-start"
                        aria-label={t("metrics.range")}
                    />
                    <Explored projectId={projectId} name={name} query={query} range={range} />
                    {metric.overflowed && (
                        <p className="text-sm text-muted-foreground">{t("metrics.overflowed")}</p>
                    )}
                    <p role="status" className="text-sm text-success empty:hidden">
                        {said}
                    </p>
                </>
            )}
            {saving && (
                <ChartDialog
                    projectId={projectId}
                    chart={kept}
                    query={query}
                    onClose={() => setSaving(false)}
                    onSaved={(chart) => {
                        setKept(chart);
                        setSaid(t("metrics.kept"));
                    }}
                />
            )}
        </div>
    );
}

function Explored({
    projectId,
    name,
    query,
    range
}: {
    projectId: string;
    name: string;
    query: charts.ChartQuery;
    range: charts.ChartRange;
}) {
    const { answer, error } = useAnswer(projectId, query, range);
    const locale = useLocale();
    const t = useTranslations("telemetry");
    return (
        <>
            <MetricChart label={name} answer={answer} error={error} height={240} />
            {answer && query.by && answer.lines.length > 0 && (
                <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                    {answer.lines.map((line) => {
                        const last = [...line.points].reverse().find((point) => point.v !== null)?.v;
                        return (
                            <li
                                key={line.label}
                                className="flex min-w-0 items-center justify-between gap-3 px-3 py-2 text-sm"
                            >
                                <span className="min-w-0 truncate" title={line.label}>
                                    {line.label || t("metrics.noLabel")}
                                </span>
                                <span className="shrink-0 tabular-nums">
                                    {last === undefined || last === null
                                        ? "-"
                                        : formatMeasure(last, answer.unit, locale)}
                                </span>
                            </li>
                        );
                    })}
                </ul>
            )}
        </>
    );
}

/** What to measure, what to split it by and what to leave out. */
function Question({
    metric,
    query,
    onChange
}: {
    metric: MetricDetail;
    query: charts.ChartQuery;
    onChange: (query: charts.ChartQuery) => void;
}) {
    const t = useTranslations("telemetry");
    const [adding, setAdding] = useState<string | null>(null);
    const free = metric.labels.filter((label) => !query.where.some((one) => one.label === label.key));
    const values = metric.labels.find((label) => label.key === adding)?.values ?? [];
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Select
                    value={charts.measureFor(metric.kind, query.measure)}
                    onValueChange={(value) =>
                        onChange({ ...query, measure: value as charts.ChartQuery["measure"] })
                    }
                    className="w-44"
                    aria-label={t("metrics.measure")}
                    options={MEASURES[metric.kind].map((value) => ({
                        value,
                        label: t(`metrics.measures.${value}` as Key)
                    }))}
                />
                {metric.labels.length > 0 && (
                    <Select
                        value={query.by ?? NONE}
                        onValueChange={(value) => onChange({ ...query, by: value === NONE ? null : value })}
                        className="w-52"
                        aria-label={t("metrics.split")}
                        options={[
                            { value: NONE, label: t("metrics.noSplit") },
                            ...metric.labels.map(({ key }) => ({
                                value: key,
                                label: t("metrics.splitBy", { label: key })
                            }))
                        ]}
                    />
                )}
                {free.length > 0 && (
                    <Select
                        value={adding ?? NONE}
                        onValueChange={(value) => setAdding(value === NONE ? null : value)}
                        className="w-44"
                        aria-label={t("metrics.filter")}
                        options={[
                            { value: NONE, label: t("metrics.filter") },
                            ...free.map(({ key }) => ({ value: key, label: key }))
                        ]}
                    />
                )}
                {adding && (
                    <AsyncSelect<string>
                        value={null}
                        cacheKey={`metric-values:${metric.id}:${adding}`}
                        load={async ({ query: words }) => ({
                            items: values.filter((value) => value.toLowerCase().includes(words.toLowerCase())),
                            next: null
                        })}
                        itemValue={(value) => value}
                        itemLabel={(value) => value}
                        placeholder={t("metrics.pickValue")}
                        className="w-52"
                        aria-label={t("metrics.pickValue")}
                        onValueChange={(value) => {
                            onChange({ ...query, where: [...query.where, { label: adding, value }] });
                            setAdding(null);
                        }}
                    />
                )}
            </div>
            {query.where.length > 0 && (
                <ul className="flex min-w-0 flex-wrap gap-1.5">
                    {query.where.map((one) => (
                        <li key={one.label} className="min-w-0">
                            <button
                                type="button"
                                onClick={() =>
                                    onChange({
                                        ...query,
                                        where: query.where.filter((other) => other !== one)
                                    })
                                }
                                className="flex max-w-full items-center gap-1.5 rounded-md bg-muted px-2 py-1 text-sm hover:bg-muted/70"
                                aria-label={t("metrics.unfilter", { label: one.label })}
                            >
                                <span className="min-w-0 truncate">
                                    {one.label}: {one.value}
                                </span>
                                <X className="size-3.5 shrink-0" aria-hidden="true" />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

// --- keeping one ----------------------------------------------------------------------

/** Mounted while it is open, so it always begins from what it is given. */
function ChartDialog({
    projectId,
    chart,
    query,
    onClose,
    onSaved
}: {
    projectId: string;
    chart: charts.ChartView | null;
    query: charts.ChartQuery;
    onClose: () => void;
    onSaved: (chart: charts.ChartView) => void;
}) {
    const t = useTranslations("telemetry");
    const [name, setName] = useState(chart?.name ?? "");
    const [board, setBoard] = useState(chart?.board ?? "");
    const [warns, setWarns] = useState(Boolean(chart?.alert));
    const [when, setWhen] = useState<charts.ChartAlert["when"]>(chart?.alert?.when ?? "above");
    const [value, setValue] = useState(chart?.alert ? String(chart.alert.value) : "");
    const [minutes, setMinutes] = useState(String(chart?.alert?.minutes ?? 5));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const parsed = charts.chartSchema.safeParse({
        name,
        board,
        query,
        alert: warns
            ? {
                  when,
                  value: value.trim() === "" ? undefined : Number(value.replace(",", ".")),
                  minutes: minutes.trim() === "" ? undefined : Number(minutes)
              }
            : null
    });
    const wrong = (field: string) =>
        !parsed.success && parsed.error.issues.some((issue) => issue.path[1] === field);

    const save = async () => {
        if (!parsed.success) return;
        setSaving(true);
        const result = await runAction(
            () => actions.saveChartAction({ projectId, chartId: chart?.id ?? null, chart: parsed.data }),
            setError
        );
        setSaving(false);
        if (result?.chart) {
            onSaved(result.chart);
            onClose();
        } else if (result?.error) setError(result.error);
    };

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{chart ? t("metrics.edit") : t("metrics.keep")}</DialogTitle>
                    <DialogDescription>{query.metric}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex min-w-0 flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void save();
                    }}
                >
                    <label className="flex flex-col gap-1.5 text-sm">
                        <span>{t("metrics.name")} *</span>
                        <Input
                            value={name}
                            maxLength={80}
                            autoFocus
                            onChange={(event) => setName(event.target.value)}
                            placeholder={t("metrics.namePlaceholder")}
                        />
                    </label>
                    <label className="flex flex-col gap-1.5 text-sm">
                        <span>{t("metrics.board")}</span>
                        <Input
                            value={board}
                            maxLength={60}
                            onChange={(event) => setBoard(event.target.value)}
                            placeholder={t("metrics.boardPlaceholder")}
                        />
                    </label>
                    <label className="flex items-center justify-between gap-3 text-sm">
                        <span>{t("metrics.warn")}</span>
                        <Switch checked={warns} onChange={setWarns} aria-label={t("metrics.warn")} />
                    </label>
                    {warns && (
                        <div className="flex min-w-0 flex-col gap-2">
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <Select
                                    value={when}
                                    onValueChange={(next) => setWhen(next === "below" ? "below" : "above")}
                                    className="w-36"
                                    aria-label={t("metrics.when")}
                                    options={(["above", "below"] as const).map((one) => ({
                                        value: one,
                                        label: t(`metrics.${one}`)
                                    }))}
                                />
                                <Input
                                    value={value}
                                    inputMode="decimal"
                                    className="w-28"
                                    aria-label={t("metrics.limit")}
                                    aria-invalid={value.trim() !== "" && wrong("value")}
                                    placeholder={t("metrics.limit")}
                                    onChange={(event) => setValue(event.target.value)}
                                />
                                <span className="text-sm text-muted-foreground">{t("metrics.over")}</span>
                                <Input
                                    value={minutes}
                                    inputMode="numeric"
                                    className="w-20"
                                    aria-label={t("metrics.minutes")}
                                    aria-invalid={minutes.trim() !== "" && wrong("minutes")}
                                    onChange={(event) => setMinutes(event.target.value)}
                                />
                                <span className="text-sm text-muted-foreground">{t("metrics.minutes")}</span>
                            </div>
                            <p className="text-xs text-muted-foreground">{t("metrics.warnHint")}</p>
                        </div>
                    )}
                    {error && (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    )}
                    <DialogFooter className="flex-wrap">
                        <Button type="button" variant="outline" onClick={onClose}>
                            {t("metrics.cancel")}
                        </Button>
                        <Button type="submit" disabled={!parsed.success || saving}>
                            {t("metrics.save")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
