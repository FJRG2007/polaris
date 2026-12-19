"use client";

/**
 * Activity history for a PostgreSQL database: the size, how much is read and
 * written, how fast, and where - over the last hour to the last month.
 *
 * Drawn from the history Polaris keeps (`lib/data/analytics`), not from readings
 * taken while the screen is open, so a chart of yesterday is there the moment the
 * screen is. Each region loads on its own and paints a skeleton shaped like itself
 * until it has an answer; once it has been seen, the last answer is on screen
 * before the next one is asked for.
 *
 * An engine with no history (everything but PostgreSQL for now) hides this
 * entirely rather than showing an error: the live panel above it is that engine's
 * activity.
 */

import * as fmt from "./format";
import { useRegion } from "./use-region";
import { formatBytes } from "@polaris/core";
import { useDataSource } from "../data-source";
import { TablesSection } from "./tables-section";
import { Loader2, RefreshCw } from "lucide-react";
import { StatementsSection } from "./statements-section";
import type { SeriesReport } from "@/lib/data/analytics/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { RANGE_KEYS, type RangeKey, type SeriesPoint } from "@/lib/data/analytics/series";
import {
    Button,
    Card,
    CardBody,
    MultiSeriesChart,
    SegmentedControl,
    TimeSeriesChart,
    type ChartSeries,
    type TimePoint
} from "@polaris/ui";
import { useState, type ReactNode } from "react";

/** How often the history is re-read while the screen is open. It changes once a
 *  minute, so asking more often only costs a round trip. */
const SERIES_POLL_MS = 30_000;

type Pick = (point: SeriesPoint) => number | null;

const line = (points: readonly SeriesPoint[], pick: Pick): TimePoint[] =>
    points.map((point) => ({ t: point.t, v: pick(point) }));

const hasData = (points: readonly SeriesPoint[], pick: Pick): boolean =>
    points.some((point) => pick(point) !== null);

export function ActivityPanel() {
    const t = useTranslations("databases");
    const source = useDataSource();
    const [range, setRange] = useState<RangeKey>("1h");
    const series = useRegion<SeriesReport>(
        `${source.key}:series:${range}`,
        async () => {
            const answer = await source.activitySeries(range);
            return { value: answer.series, error: answer.error };
        },
        SERIES_POLL_MS
    );

    const report = series.value;
    // An engine with no history: nothing to draw, nothing to apologize for.
    if (report && !report.supported) return null;

    return (
        <section className="flex min-w-0 flex-col gap-3" aria-label={t("activity.title")}>
            <div className="flex flex-wrap items-center gap-2">
                <h3 className="me-auto min-w-0 truncate text-sm font-medium">
                    {t("activity.title")}
                </h3>
                <SegmentedControl
                    size="sm"
                    aria-label={t("activity.range")}
                    value={range}
                    onValueChange={setRange}
                    options={RANGE_KEYS.map((key) => ({
                        value: key,
                        label: t(`activity.ranges.${key}`)
                    }))}
                />
                <Button
                    size="icon-sm"
                    variant="ghost"
                    title={t("activity.refresh")}
                    aria-label={t("activity.refresh")}
                    onClick={series.refresh}
                >
                    {series.loading ? (
                        <Loader2 className="size-4 animate-spin" />
                    ) : (
                        <RefreshCw className="size-4" />
                    )}
                </Button>
            </div>

            {series.error && !report ? (
                <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink">
                    {series.error}
                </p>
            ) : null}

            {report === null ? <SeriesSkeleton /> : <Series report={report} />}

            <StatementsSection />
            <TablesSection />
        </section>
    );
}

function Series({ report }: { report: SeriesReport }) {
    const t = useTranslations("databases");
    const { points, totals, from, to } = report;
    const last = (pick: Pick): number | null => {
        for (let index = points.length - 1; index >= 0; index -= 1) {
            const value = pick(points[index] as SeriesPoint);
            if (value !== null) return value;
        }
        return null;
    };
    const written = (point: SeriesPoint): number | null =>
        point.inserted === null && point.updated === null && point.deleted === null
            ? null
            : (point.inserted ?? 0) + (point.updated ?? 0) + (point.deleted ?? 0);
    const statements = hasData(points, (point) => point.readMs) || hasData(points, (point) => point.writeMs);

    const chart = (
        title: string,
        pick: Pick,
        format: (value: number) => string,
        summary: "avg" | "last" | "sum" | "max" = "avg",
        max?: number
    ): ReactNode => (
        <ChartCard key={title}>
            <TimeSeriesChart
                points={line(points, pick)}
                from={from}
                to={to}
                label={title}
                summary={summary}
                format={format}
                {...(max === undefined ? {} : { max })}
            />
        </ChartCard>
    );

    const multi = (title: string, lines: ChartSeries[], format: (value: number) => string) => (
        <ChartCard key={title}>
            <MultiSeriesChart series={lines} from={from} to={to} label={title} format={format} />
        </ChartCard>
    );

    return (
        <>
            {report.readings < 2 ? (
                <p className="rounded-md border border-border px-3 py-2 text-xs text-muted-foreground">
                    {t("activity.collecting")}
                </p>
            ) : null}

            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Tile label={t("activity.tiles.size")} value={formatSize(last((p) => p.size))} />
                <Tile label={t("activity.tiles.connections")} value={fmt.count(last((p) => p.connections))} />
                <Tile label={t("activity.tiles.transactions")} value={fmt.rate(totals?.commits ?? null)} />
                <Tile label={t("activity.tiles.cacheHit")} value={fmt.percent(totals?.hitRate ?? null)} />
                <Tile label={t("activity.tiles.rowsRead")} value={fmt.rate(totals?.rowsRead ?? null)} />
                <Tile label={t("activity.tiles.rowsWritten")} value={fmt.rate(totals ? written(totals) : null)} />
                <Tile
                    label={t("activity.tiles.readLatency")}
                    value={fmt.millis(totals?.readMs ?? null)}
                    hint={statements ? undefined : t("activity.tiles.needsStatements")}
                />
                <Tile
                    label={t("activity.tiles.writeLatency")}
                    value={fmt.millis(totals?.writeMs ?? null)}
                    hint={statements ? undefined : t("activity.tiles.needsStatements")}
                />
            </div>

            <div className="grid gap-3 lg:grid-cols-2">
                {chart(t("activity.charts.transactions"), (p) => p.commits, fmt.rate)}
                {multi(
                    t("activity.charts.rowsWritten"),
                    [
                        { key: "i", label: t("activity.series.inserted"), points: line(points, (p) => p.inserted) },
                        { key: "u", label: t("activity.series.updated"), points: line(points, (p) => p.updated) },
                        { key: "d", label: t("activity.series.deleted"), points: line(points, (p) => p.deleted) }
                    ],
                    fmt.rate
                )}
                {chart(t("activity.charts.rowsRead"), (p) => p.rowsRead, fmt.rate)}
                {chart(t("activity.charts.cacheHit"), (p) => p.hitRate, fmt.percent, "avg", 100)}
                {statements
                    ? multi(
                          t("activity.charts.latency"),
                          [
                              { key: "r", label: t("activity.series.read"), points: line(points, (p) => p.readMs) },
                              { key: "w", label: t("activity.series.write"), points: line(points, (p) => p.writeMs) }
                          ],
                          fmt.millis
                      )
                    : null}
                {statements
                    ? multi(
                          t("activity.charts.queries"),
                          [
                              { key: "r", label: t("activity.series.read"), points: line(points, (p) => p.readQps) },
                              { key: "w", label: t("activity.series.write"), points: line(points, (p) => p.writeQps) }
                          ],
                          fmt.rate
                      )
                    : null}
                {chart(t("activity.charts.size"), (p) => p.size, (v) => formatBytes(v), "last")}
                {chart(t("activity.charts.connections"), (p) => p.connections, fmt.count, "last")}
                {chart(t("activity.charts.spilled"), (p) => p.tempBytes, (v) => formatBytes(v), "avg")}
                {chart(t("activity.charts.deadlocks"), (p) => p.deadlocks, fmt.count, "sum")}
            </div>
        </>
    );
}

const formatSize = (value: number | null): string => (value === null ? fmt.dash : formatBytes(value));

function ChartCard({ children }: { children: ReactNode }) {
    return (
        <Card>
            <CardBody className="min-w-0 p-3">{children}</CardBody>
        </Card>
    );
}

function Tile({ label, value, hint }: { label: string; value: string; hint?: string | undefined }) {
    return (
        <Card>
            <CardBody className="flex min-w-0 flex-col gap-0.5 p-3">
                <span className="truncate text-xs text-muted-foreground" title={label}>
                    {label}
                </span>
                <span className="text-lg font-semibold tabular-nums">{value}</span>
                {hint ? (
                    <span className="truncate text-[0.6875rem] text-muted-foreground" title={hint}>
                        {hint}
                    </span>
                ) : null}
            </CardBody>
        </Card>
    );
}

/** The series region before its first answer: the tiles and charts' own shapes. */
function SeriesSkeleton() {
    return (
        <div className="flex flex-col gap-3" aria-hidden="true">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {Array.from({ length: 8 }, (_, index) => (
                    <div key={index} className="h-[4.5rem] animate-pulse rounded-lg bg-muted" />
                ))}
            </div>
            <div className="grid gap-3 lg:grid-cols-2">
                {Array.from({ length: 4 }, (_, index) => (
                    <div key={index} className="h-48 animate-pulse rounded-lg bg-muted" />
                ))}
            </div>
        </div>
    );
}
