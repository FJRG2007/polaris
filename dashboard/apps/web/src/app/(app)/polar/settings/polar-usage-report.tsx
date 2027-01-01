"use client";

/**
 * The top of Polar's Usage page: what this person spent over a period, per
 * day, per model and per chat, laid out as the provider consoles lay theirs
 * (a daily chart over a period, then the period split by model).
 *
 * The heading and the period picker paint at once; only the figures wait,
 * behind skeletons shaped like them. The last report seen for a period is kept
 * for the tab, so going back to it shows it at once and refreshes underneath.
 */

import { useDisplayFormat } from "@/components/display-format";
import { Info, RotateCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { IntegrationLogo } from "@/components/logos";
import { modelLabel } from "@/components/polar/routing-editor";
import { UsageBreakdown } from "./polar-usage-breakdown";
import { formatTokens, formatUsd } from "@/lib/polar/usage-format";
import { Badge, Button, SegmentedControl, Skeleton, cn, settingType, Popover, PopoverContent, PopoverTrigger } from "@polaris/ui";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import type { ModelSelectorProvider } from "@/components/polar/elements/model-selector";
import {
    POLAR_USAGE_RANGES,
    type PolarUsageRange,
    type PolarUsageReport
} from "@/lib/polar/usage-report-shape";
import { loadUsageReportAction } from "./routing-actions";

type Load =
    { state: "loading" } | { state: "failed" } | { state: "ready"; report: PolarUsageReport };

const CACHE_PREFIX = "polaris.polar-usage-report.";

function cached(range: PolarUsageRange, scope = ""): PolarUsageReport | null {
    try {
        const raw = sessionStorage.getItem(`${CACHE_PREFIX}${scope}${range}`);
        return raw ? (JSON.parse(raw) as PolarUsageReport) : null;
    } catch {
        return null;
    }
}

function remember(range: PolarUsageRange, report: PolarUsageReport, scope = "") {
    try {
        sessionStorage.setItem(`${CACHE_PREFIX}${scope}${range}`, JSON.stringify(report));
    } catch {
        // Storage refused (private window, quota): the next visit loads again.
    }
}

/** Where a report is read from: this person's own (the default), or the
 *  deployment's for an administrator (`deployment-usage-card.tsx`). */
export type UsageReportSource = (
    range: PolarUsageRange
) => Promise<{ report?: PolarUsageReport; error?: string }>;

export function UsageReportCard({
    providers,
    source = loadUsageReportAction,
    scope = "",
    title,
    intro
}: {
    providers: ModelSelectorProvider[] | null;
    source?: UsageReportSource;
    /** Kept apart in the tab's cache from the person's own report. */
    scope?: string;
    title?: string;
    intro?: string;
}) {
    const t = useTranslations("polar");
    const [range, setRange] = useState<PolarUsageRange>("30d");
    const [load, setLoad] = useState<Load>({ state: "loading" });
    const [attempt, setAttempt] = useState(0);
    const latest = useRef(0);

    useEffect(() => {
        const request = ++latest.current;
        const known = cached(range, scope);
        setLoad(known ? { state: "ready", report: known } : { state: "loading" });
        void source(range)
            .then((result) => {
                if (request !== latest.current) return;
                if (result.report) {
                    remember(range, result.report, scope);
                    setLoad({ state: "ready", report: result.report });
                } else if (!known) setLoad({ state: "failed" });
            })
            .catch(() => {
                if (request === latest.current && !known) setLoad({ state: "failed" });
            });
    }, [range, attempt, source, scope]);

    return (
        <section className="flex min-w-0 flex-col gap-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                    <h2 className="text-sm font-medium text-foreground">
                        {title ?? t("usageReport.title")}
                    </h2>
                    <p className={settingType.hint}>{intro ?? t("usageReport.intro")}</p>
                </div>
                <SegmentedControl
                    aria-label={t("usageReport.range")}
                    value={range}
                    onValueChange={setRange}
                    options={POLAR_USAGE_RANGES.map((value) => ({
                        value,
                        label:
                            value === "24h"
                                ? t("gatewayKeys.analytics.range24h")
                                : t(`usageReport.ranges.${value}` as const)
                    }))}
                />
            </div>
            <UsageReportData
                load={load}
                providers={providers}
                onRetry={() => setAttempt((count) => count + 1)}
            />
        </section>
    );
}

/** The figures: skeletons while they load, a retry when they failed, the report when they came. */
export function UsageReportData({
    load,
    providers,
    onRetry
}: {
    load: Load;
    providers: ModelSelectorProvider[] | null;
    onRetry: () => void;
}) {
    const t = useTranslations("polar");
    if (load.state === "loading") {
        return (
            <div className="flex flex-col gap-4" aria-busy="true">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {Array.from({ length: 4 }, (_, index) => (
                        <div
                            key={index}
                            className="flex flex-col gap-2 rounded-md border border-border p-3"
                        >
                            <Skeleton className="h-3 w-16" />
                            <Skeleton className="h-5 w-12" />
                        </div>
                    ))}
                </div>
                <Skeleton className="h-36 w-full rounded-md" />
                <Skeleton className="h-32 w-full rounded-md" />
            </div>
        );
    }
    if (load.state === "failed") {
        return (
            <div
                role="alert"
                className="flex flex-col items-center gap-3 rounded-md border border-border px-4 py-8 text-center"
            >
                <p className={settingType.error}>{t("usageReport.failed")}</p>
                <Button size="sm" variant="outline" onClick={onRetry}>
                    <RotateCw className="size-4 shrink-0" />
                    {t("usageReport.retry")}
                </Button>
            </div>
        );
    }
    if (load.report.totals.answers === 0) {
        return (
            <p
                className={cn(
                    settingType.body,
                    "rounded-md border border-border px-4 py-8 text-center text-muted-foreground"
                )}
            >
                {t("usageReport.empty")}
            </p>
        );
    }
    return <Report report={load.report} providers={providers} />;
}

function Report({
    report,
    providers
}: {
    report: PolarUsageReport;
    providers: ModelSelectorProvider[] | null;
}) {
    const display = useDisplayFormat();
    const numberLocale = useDisplayFormat().numberLocale;
    const t = useTranslations("polar");
    const locale = useLocale();
    const tokens = (count: number) => formatTokens(count, locale, numberLocale);
    const { totals } = report;
    const previous = report.extras?.previous;
    /** "+12% vs previous period", or nothing when there is nothing to compare. */
    const change = (current: number, before: number | undefined) =>
        before === undefined || before === 0
            ? undefined
            : t("usageReport.change", {
                  change: `${current >= before ? "+" : ""}${Math.round(((current - before) / before) * 100).toLocaleString(numberLocale)}%`
              });
    const { insights } = report;
    const before = previous ? previous.inputTokens + previous.outputTokens : undefined;
    // The figures that matter; how each is counted sits on its own tile.
    const tiles: Figure[] = [
        {
            label: t("usageReport.cost"),
            value: formatUsd(totals.costUsd, numberLocale),
            note: change(totals.costUsd, previous?.costUsd),
            about:
                totals.unpriced > 0
                    ? t("usageReport.unpriced", { count: totals.unpriced })
                    : undefined
        },
        {
            label: t("usageReport.tokens"),
            value: tokens(totals.inputTokens + totals.outputTokens),
            note: change(totals.inputTokens + totals.outputTokens, before)
        },
        {
            label: t("usageReport.answers"),
            value: totals.answers.toLocaleString(numberLocale),
            note: change(totals.answers, previous?.answers)
        },
        ...(insights
            ? [
                  {
                      label: t("gatewayKeys.analytics.successRate"),
                      value: percent(insights.successRate, locale),
                      about: t("gatewayKeys.analytics.successNote")
                  }
              ]
            : [])
    ];
    const rest: Figure[] = [
        {
            label: t("usageReport.input"),
            value: tokens(totals.inputTokens),
            note: change(totals.inputTokens, previous?.inputTokens)
        },
        {
            label: t("usageReport.output"),
            value: tokens(totals.outputTokens),
            note: change(totals.outputTokens, previous?.outputTokens)
        },
        {
            label: t("usageReport.cached"),
            value: tokens(totals.cachedTokens),
            note: change(totals.cachedTokens, previous?.cachedTokens)
        },
        ...(insights
            ? [
                  {
                      label: t("gatewayKeys.analytics.failures"),
                      value: display.number(insights.failures)
                  },
                  {
                      label: t("gatewayKeys.analytics.cacheHits"),
                      value: display.number(insights.cacheHits)
                  },
                  {
                      label: t("gatewayKeys.analytics.avgAnswer"),
                      value: duration(insights.avgAnswerMs, locale, t)
                  }
              ]
            : [])
    ];
    return (
        <div className="flex min-w-0 flex-col gap-4">
            <div className="flex min-w-0 flex-col gap-2">
                <Tiles tiles={tiles} className="sm:grid-cols-4" />
                <details className="min-w-0">
                    <summary
                        className={cn(
                            settingType.hint,
                            "w-fit cursor-pointer select-none py-1 [@media(pointer:coarse)]:py-3"
                        )}
                    >
                        {t("usageReport.more")}
                    </summary>
                    <Tiles tiles={rest} className="pt-2 sm:grid-cols-3" />
                </details>
            </div>
            <TokensChart report={report} />
            {report.insights ? <RequestsChart report={report} /> : null}
            {report.insights ? <ProvidersTable report={report} providers={providers} /> : null}
            {report.insights ? <KeysTable report={report} /> : null}
            {report.insights?.people ? <PeopleTable report={report} /> : null}
            <UsageBreakdown report={report} providers={providers} />
            <LatencyTable report={report} providers={providers} />
        </div>
    );
}

interface Figure {
    label: string;
    value: string;
    note?: string;
    /** How the figure is counted, behind the mark beside its label. */
    about?: string;
}

/** A row of figures, each a label over its value. */
function Tiles({ tiles, className }: { tiles: ReadonlyArray<Figure>; className: string }) {
    return (
        <dl className={cn("grid grid-cols-2 gap-3", className)}>
            {tiles.map((tile) => (
                <div key={tile.label} className="min-w-0 rounded-md border border-border p-3">
                    <dt className={cn(settingType.hint, "flex min-w-0 items-center gap-1")}>
                        <span className="min-w-0 truncate" title={tile.label}>
                            {tile.label}
                        </span>
                        {tile.about ? <About text={tile.about} /> : null}
                    </dt>
                    <dd
                        className="truncate text-base font-semibold tabular-nums"
                        title={tile.value}
                    >
                        {tile.value}
                    </dd>
                    {tile.note ? (
                        <dd className={cn(settingType.hint, "truncate")} title={tile.note}>
                            {tile.note}
                        </dd>
                    ) : null}
                </div>
            ))}
        </dl>
    );
}

/** A note on how a figure is counted, opened by a press so a finger can too. */
function About({ text }: { text: string }) {
    return (
        <Popover>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    aria-label={text}
                    className="-my-1 grid size-6 shrink-0 place-items-center rounded-md hover:text-foreground [@media(pointer:coarse)]:-my-3 [@media(pointer:coarse)]:size-11"
                >
                    <Info className="size-3.5" aria-hidden />
                </button>
            </PopoverTrigger>
            <PopoverContent className={cn(settingType.small, "w-64 max-w-[calc(100vw-2rem)] p-3")}>
                {text}
            </PopoverContent>
        </Popover>
    );
}

const CHART_HEIGHT = 120;
/** The surface gap between the two stacked segments, in chart units. */
const SEGMENT_GAP = 2;

/**
 * Tokens per day as stacked bars: input at the base in the primary tone,
 * output above it in a lighter step of the same hue, a surface gap between.
 * Inline SVG like the API usage chart; each day names its own figures on hover.
 */
function TokensChart({ report }: { report: PolarUsageReport }) {
    const numberLocale = useDisplayFormat().numberLocale;
    const t = useTranslations("polar");
    const locale = useLocale();
    const peak = Math.max(...report.days.map((day) => day.inputTokens + day.outputTokens), 1);
    const day = bucketLabel(report, locale);
    const first = report.days[0];
    const last = report.days[report.days.length - 1];
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-medium text-foreground">{t("usageReport.perDay")}</h3>
                <span className={cn(settingType.hint, "flex items-center gap-3")}>
                    <span className="inline-flex items-center gap-1">
                        <span className="size-2 rounded-sm bg-primary" aria-hidden="true" />
                        {t("usageReport.input")}
                    </span>
                    <span className="inline-flex items-center gap-1">
                        <span className="size-2 rounded-sm bg-primary/40" aria-hidden="true" />
                        {t("usageReport.output")}
                    </span>
                </span>
            </div>
            <div className="rounded-md border border-border p-3">
                <svg
                    viewBox={`0 0 ${report.days.length * 10} ${CHART_HEIGHT}`}
                    preserveAspectRatio="none"
                    className="block h-32 w-full"
                    role="img"
                    aria-label={t("usageReport.chartLabel", {
                        input: formatTokens(report.totals.inputTokens, locale, numberLocale),
                        output: formatTokens(report.totals.outputTokens, locale, numberLocale)
                    })}
                >
                    {report.days.map((point, index) => {
                        const input = (point.inputTokens / peak) * CHART_HEIGHT;
                        const output = (point.outputTokens / peak) * CHART_HEIGHT;
                        const x = index * 10;
                        return (
                            <g key={point.t}>
                                <title>
                                    {t("usageReport.dayTip", {
                                        day: day(point.t),
                                        answers: point.answers.toLocaleString(numberLocale),
                                        input: formatTokens(
                                            point.inputTokens,
                                            locale,
                                            numberLocale
                                        ),
                                        output: formatTokens(
                                            point.outputTokens,
                                            locale,
                                            numberLocale
                                        ),
                                        cost: formatUsd(point.costUsd, numberLocale)
                                    })}
                                </title>
                                {/* The full column is the hover target, so a quiet day still says it was quiet. */}
                                <rect
                                    x={x}
                                    y={0}
                                    width={10}
                                    height={CHART_HEIGHT}
                                    fill="transparent"
                                />
                                {input > 0 ? (
                                    <rect
                                        x={x + 1}
                                        y={CHART_HEIGHT - input}
                                        width={8}
                                        height={input}
                                        className="fill-primary"
                                    />
                                ) : null}
                                {output > SEGMENT_GAP ? (
                                    <rect
                                        x={x + 1}
                                        y={CHART_HEIGHT - input - output}
                                        width={8}
                                        height={output - (input > 0 ? SEGMENT_GAP : 0)}
                                        className="fill-primary/40"
                                    />
                                ) : null}
                            </g>
                        );
                    })}
                </svg>
                {first && last ? (
                    <div className={cn(settingType.hint, "mt-1 flex justify-between gap-2")}>
                        <span className="truncate">{day(first.t)}</span>
                        <span className="truncate">{day(last.t)}</span>
                    </div>
                ) : null}
            </div>
        </div>
    );
}

/** How a bucket's start is said: its day, or its hour on the 24-hour report. */
function bucketLabel(report: PolarUsageReport, locale: string): (time: number) => string {
    const format = new Intl.DateTimeFormat(
        locale,
        report.bucket === "hour"
            ? { dateStyle: "short", timeStyle: "short", timeZone: "UTC" }
            : { dateStyle: "medium", timeZone: "UTC" }
    );
    return (time) => format.format(time);
}

const TH = "whitespace-nowrap px-3 py-2 text-end font-medium";
const TD = "whitespace-nowrap px-3 py-2 text-end tabular-nums";

/** A response time as read: milliseconds under a second, seconds past it. */
function duration(
    ms: number | null,
    numberLocale: string,
    t: NamespaceTranslator<"polar">
): string {
    if (ms === null) return "-";
    if (ms < 1000) return t("usageReport.ms", { ms: ms.toLocaleString(numberLocale) });
    return t("usageReport.seconds", {
        seconds: (ms / 1000).toLocaleString(numberLocale, { maximumFractionDigits: 1 })
    });
}

/**
 * How fast each model answered: time to the first token and to the end, p50
 * and p95, over the answers that were timed. Answers from before timing are
 * left out and said to be, never read as instant.
 */
function LatencyTable({
    report,
    providers
}: {
    report: PolarUsageReport;
    providers: ModelSelectorProvider[] | null;
}) {
    const numberLocale = useDisplayFormat().numberLocale;
    const t = useTranslations("polar");
    // A report kept from before answers were timed has no list.
    const rows = report.latency ?? [];
    const timed = rows.reduce((sum, row) => sum + row.timed, 0);
    const untimed = Math.max(0, report.totals.answers - timed);
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <h3 className="text-xs font-medium text-foreground">{t("usageReport.latency")}</h3>
            {rows.length === 0 ? (
                <p className={settingType.hint}>{t("usageReport.latencyEmpty")}</p>
            ) : (
                <div className="overflow-x-auto rounded-md border border-border">
                    <table className={cn(settingType.body, "w-full min-w-[36rem]")}>
                        <thead className="bg-surface/60 text-start">
                            <tr>
                                <th className="w-full max-w-0 px-3 py-2 font-medium">
                                    {t("usageReport.model")}
                                </th>
                                <th className={TH}>{t("usageReport.timed")}</th>
                                <th className={TH}>{t("usageReport.firstTokenP50")}</th>
                                <th className={TH}>{t("usageReport.firstTokenP95")}</th>
                                <th className={TH}>{t("usageReport.answerP50")}</th>
                                <th className={TH}>{t("usageReport.answerP95")}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((row) => {
                                const name = modelLabel(
                                    { provider: row.provider, model: row.model },
                                    providers
                                ).label;
                                return (
                                    <tr
                                        key={`${row.provider}/${row.model}`}
                                        className="border-t border-border"
                                    >
                                        <td className="w-full max-w-0 px-3 py-2">
                                            <span className="flex min-w-0 items-center gap-2">
                                                <IntegrationLogo
                                                    slug={row.provider}
                                                    className="size-4 shrink-0"
                                                />
                                                <span
                                                    className="min-w-0 truncate"
                                                    title={`${row.provider}/${row.model}`}
                                                >
                                                    {name}
                                                </span>
                                            </span>
                                        </td>
                                        <td className={cn(TD, "text-muted-foreground")}>
                                            {row.timed.toLocaleString(numberLocale)}
                                        </td>
                                        <td className={TD}>
                                            {duration(row.firstTokenP50, numberLocale, t)}
                                        </td>
                                        <td className={cn(TD, "text-muted-foreground")}>
                                            {duration(row.firstTokenP95, numberLocale, t)}
                                        </td>
                                        <td className={TD}>
                                            {duration(row.answerP50, numberLocale, t)}
                                        </td>
                                        <td className={cn(TD, "text-muted-foreground")}>
                                            {duration(row.answerP95, numberLocale, t)}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
            {untimed > 0 ? (
                <p className={settingType.hint}>{t("usageReport.untimed", { count: untimed })}</p>
            ) : null}
        </div>
    );
}

/** A share as a percentage, or "-" with nothing to divide. */
function percent(share: number | null, locale: string): string {
    if (share === null) return "-";
    return share.toLocaleString(locale, { style: "percent", maximumFractionDigits: 1 });
}

/** Answers per bucket, one series in the primary tone, each bar naming its
 *  own count on hover - the volume the tokens chart above is spread over. */
function RequestsChart({ report }: { report: PolarUsageReport }) {
    const t = useTranslations("polar");
    const locale = useLocale();
    const peak = Math.max(...report.days.map((bucket) => bucket.answers), 1);
    const label = bucketLabel(report, locale);
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <h3 className="text-xs font-medium text-foreground">
                {report.bucket === "hour"
                    ? t("gatewayKeys.analytics.perHour")
                    : t("gatewayKeys.analytics.perDay")}
            </h3>
            <div className="rounded-md border border-border p-3">
                <svg
                    viewBox={`0 0 ${report.days.length * 10} ${CHART_HEIGHT}`}
                    preserveAspectRatio="none"
                    className="block h-24 w-full"
                    role="img"
                    aria-label={t("gatewayKeys.analytics.requestsLabel", {
                        count: report.totals.answers
                    })}
                >
                    {report.days.map((bucket, index) => {
                        const height = (bucket.answers / peak) * CHART_HEIGHT;
                        const x = index * 10;
                        return (
                            <g key={bucket.t}>
                                <title>
                                    {t("gatewayKeys.analytics.requestsTip", {
                                        when: label(bucket.t),
                                        count: bucket.answers
                                    })}
                                </title>
                                <rect
                                    x={x}
                                    y={0}
                                    width={10}
                                    height={CHART_HEIGHT}
                                    fill="transparent"
                                />
                                {height > 0 ? (
                                    <rect
                                        x={x + 1}
                                        y={CHART_HEIGHT - height}
                                        width={8}
                                        height={height}
                                        className="fill-primary"
                                    />
                                ) : null}
                            </g>
                        );
                    })}
                </svg>
            </div>
        </div>
    );
}

/** Per provider: answers, failures and the success rate, tokens, cache and
 *  mean answer time. */
function ProvidersTable({
    report,
    providers
}: {
    report: PolarUsageReport;
    providers: ModelSelectorProvider[] | null;
}) {
    const display = useDisplayFormat();
    const t = useTranslations("polar");
    const locale = useLocale();
    const rows = report.insights?.providers ?? [];
    if (rows.length === 0) return null;
    const tokens = (count: number) => formatTokens(count, locale);
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <h3 className="text-xs font-medium text-foreground">
                {t("gatewayKeys.analytics.byProvider")}
            </h3>
            <div className="overflow-x-auto rounded-md border border-border">
                <table className={cn(settingType.body, "w-full min-w-[40rem]")}>
                    <thead className="bg-surface/60 text-start">
                        <tr>
                            <th className="w-full max-w-0 px-3 py-2 font-medium">
                                {t("gatewayKeys.analytics.provider")}
                            </th>
                            <th className={TH}>{t("usageReport.answers")}</th>
                            <th className={TH}>{t("gatewayKeys.analytics.failures")}</th>
                            <th className={TH}>{t("gatewayKeys.analytics.successRate")}</th>
                            <th className={TH}>{t("usageReport.input")}</th>
                            <th className={TH}>{t("usageReport.output")}</th>
                            <th className={TH}>{t("gatewayKeys.analytics.avgAnswer")}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row) => {
                            const name =
                                providers?.find((one) => one.provider === row.provider)?.name ??
                                row.provider;
                            return (
                                <tr key={row.provider} className="border-t border-border">
                                    <td className="w-full max-w-0 px-3 py-2">
                                        <span className="flex min-w-0 items-center gap-2">
                                            <IntegrationLogo
                                                slug={row.provider}
                                                className="size-4 shrink-0"
                                            />
                                            <span className="min-w-0 truncate" title={row.provider}>
                                                {name}
                                            </span>
                                        </span>
                                    </td>
                                    <td className={TD}>{display.number(row.answers)}</td>
                                    <td
                                        className={cn(
                                            TD,
                                            row.failures > 0
                                                ? "text-warning-ink"
                                                : "text-muted-foreground"
                                        )}
                                    >
                                        {display.number(row.failures)}
                                    </td>
                                    <td className={TD}>{percent(row.successRate, locale)}</td>
                                    <td className={TD}>{tokens(row.inputTokens)}</td>
                                    <td className={TD}>{tokens(row.outputTokens)}</td>
                                    <td className={cn(TD, "text-muted-foreground")}>
                                        {duration(row.avgAnswerMs, locale, t)}
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
        </div>
    );
}

/** Per key: which of the stored keys answered, and what each spent. */
function KeysTable({ report }: { report: PolarUsageReport }) {
    const display = useDisplayFormat();
    const t = useTranslations("polar");
    const locale = useLocale();
    const rows = report.insights?.keys ?? [];
    if (rows.length === 0) return null;
    const tokens = (count: number) => formatTokens(count, locale);
    const nameOf = (row: (typeof rows)[number]) =>
        row.name ??
        (row.owner === "other"
            ? t("gatewayKeys.analytics.someonesKey")
            : t("gatewayKeys.analytics.removedKey"));
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <h3 className="text-xs font-medium text-foreground">
                {t("gatewayKeys.analytics.byKey")}
            </h3>
            <div className="overflow-x-auto rounded-md border border-border">
                <table className={cn(settingType.body, "w-full min-w-[36rem]")}>
                    <thead className="bg-surface/60 text-start">
                        <tr>
                            <th className="w-full max-w-0 px-3 py-2 font-medium">
                                {t("gatewayKeys.analytics.key")}
                            </th>
                            <th className={TH}>{t("usageReport.answers")}</th>
                            <th className={TH}>{t("usageReport.input")}</th>
                            <th className={TH}>{t("usageReport.output")}</th>
                            <th className={TH}>{t("usageReport.cost")}</th>
                            <th className={TH}>{t("gatewayKeys.analytics.avgAnswer")}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row) => (
                            <tr key={row.keyId} className="border-t border-border">
                                <td className="w-full max-w-0 px-3 py-2">
                                    <span className="flex min-w-0 items-center gap-2">
                                        <IntegrationLogo
                                            slug={row.provider}
                                            className="size-4 shrink-0"
                                        />
                                        <span className="min-w-0 truncate" title={nameOf(row)}>
                                            {nameOf(row)}
                                        </span>
                                        {row.owner === "instance" ? (
                                            <Badge variant="neutral" className="shrink-0">
                                                {t("routing.usage.unitemized.instance")}
                                            </Badge>
                                        ) : null}
                                    </span>
                                </td>
                                <td className={TD}>{display.number(row.answers)}</td>
                                <td className={TD}>{tokens(row.inputTokens)}</td>
                                <td className={TD}>{tokens(row.outputTokens)}</td>
                                <td className={TD}>{formatUsd(row.costUsd, locale)}</td>
                                <td className={cn(TD, "text-muted-foreground")}>
                                    {duration(row.avgAnswerMs, locale, t)}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    );
}

/** The deployment's report only: who spent the most in the period. */
function PeopleTable({ report }: { report: PolarUsageReport }) {
    const display = useDisplayFormat();
    const t = useTranslations("polar");
    const locale = useLocale();
    const rows = report.insights?.people ?? [];
    if (rows.length === 0) return null;
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <h3 className="text-xs font-medium text-foreground">
                {t("gatewayKeys.analytics.byPerson")}
            </h3>
            <div className="overflow-x-auto rounded-md border border-border">
                <table className={cn(settingType.body, "w-full min-w-[28rem]")}>
                    <thead className="bg-surface/60 text-start">
                        <tr>
                            <th className="w-full max-w-0 px-3 py-2 font-medium">
                                {t("gatewayKeys.analytics.person")}
                            </th>
                            <th className={TH}>{t("usageReport.answers")}</th>
                            <th className={TH}>{t("usageReport.tokens")}</th>
                            <th className={TH}>{t("usageReport.cost")}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row) => (
                            <tr key={row.userId} className="border-t border-border">
                                <td className="w-full max-w-0 px-3 py-2">
                                    <span className="block truncate" title={row.name ?? undefined}>
                                        {row.name ?? t("gatewayKeys.analytics.removedPerson")}
                                    </span>
                                </td>
                                <td className={TD}>{display.number(row.answers)}</td>
                                <td className={TD}>{formatTokens(row.tokens, locale)}</td>
                                <td className={TD}>{formatUsd(row.costUsd, locale)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    );
}
