"use client";

/**
 * How a repository's pipelines have been doing: rates and times for a period,
 * runs by day, and each workflow and job beside them.
 */

import { RowsWaiting } from "@/app/(app)/apps/runners/waiting";
import { useState } from "react";
import { readPoll } from "@/lib/poll-fetch";
import { downloadCsv } from "@/lib/runners/csv";
import type { NamespaceKey } from "@/lib/i18n/types";
import type { Read } from "@/lib/runners/actions-api";
import { Button, Select } from "@polaris/ui";
import type { DayFigures, Figures } from "@/lib/runners/insight";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ProblemNote, useLive } from "@/app/(app)/apps/runners/live";
import type { InsightView } from "@/app/(app)/apps/runners/insight-reads";

const PERIODS = ["7", "30", "90"] as const;
const ORDERS = ["busiest", "slowest", "failing"] as const;
type Order = (typeof ORDERS)[number];

export function duration(ms: number): string {
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** Of the runs that ended one way or the other; canceled ones say nothing. */
function rate(figures: Figures): number | null {
    const decided = figures.success + figures.failure;
    return decided ? figures.success / decided : null;
}

const percent = (value: number | null) => (value === null ? "-" : `${Math.round(value * 100)}%`);

function ordered(rows: readonly Figures[], order: Order): Figures[] {
    const sorted = [...rows];
    if (order === "slowest") sorted.sort((a, b) => b.p50 - a.p50);
    if (order === "failing") sorted.sort((a, b) => b.failure - a.failure || (rate(a) ?? 1) - (rate(b) ?? 1));
    return sorted;
}

const COLUMNS = ["runs", "success", "failed", "p50", "p95", "wait"] as const;

function cells(row: Figures, jobs: boolean): string[] {
    return [
        String(row.total),
        percent(rate(row)),
        String(row.failure),
        duration(row.p50),
        duration(row.p95),
        jobs ? duration(row.waitP50) : "-"
    ];
}

export function InsightTab({ repo }: { repo: string }) {
    const t = useTranslations("runners");
    const [days, setDays] = useState<(typeof PERIODS)[number]>("30");
    const [order, setOrder] = useState<Order>("busiest");
    const read = useLive<InsightView>(
        `insight:${repo}:${days}`,
        (signal) => readPoll<Read<InsightView>>("/api/runners/insight", { repo, days }, signal),
        (data) => (data?.backfilling ? 10_000 : 60_000)
    );
    const data = read.data;

    const exportRows = () => {
        if (!data) return;
        const header = [t("insight.workflow"), t("insight.job"), ...COLUMNS.map((name) => t(`insight.columns.${name}`))];
        downloadCsv("insight.csv", [
            header,
            ...data.workflows.map((row) => [row.workflow, "", ...cells(row, false)]),
            ...data.jobList.map((row) => [row.workflow, row.job, ...cells(row, true)])
        ]);
    };

    return (
        <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
                <Select
                    aria-label={t("insight.period")}
                    className="w-40"
                    value={days}
                    onValueChange={(value) => setDays(value as (typeof PERIODS)[number])}
                    options={PERIODS.map((value) => ({ value, label: t("insight.lastDays", { count: Number(value) }) }))}
                />
                <Select
                    aria-label={t("insight.order")}
                    className="w-44"
                    value={order}
                    onValueChange={(value) => setOrder(value as Order)}
                    options={ORDERS.map((value) => ({
                        value,
                        label: t(`insight.orders.${value}` as NamespaceKey<"runners">)
                    }))}
                />
                <Button variant="secondary" size="sm" disabled={!data?.runs.total} onClick={exportRows}>
                    {t("insight.export")}
                </Button>
            </div>
            <ProblemNote problem={read.problem} />
            {data?.backfilling ? (
                <p role="status" className="text-xs text-muted-foreground">
                    {t("insight.backfilling")}
                </p>
            ) : null}
            {!data ? (
                read.problem ? null : (
                    <RowsWaiting />
                )
            ) : !data.runs.total ? (
                <p className="text-sm text-muted-foreground">{t("insight.empty")}</p>
            ) : (
                <>
                    <Tiles data={data} />
                    <Chart days={data.days} period={Number(days)} />
                    <Table title={t("insight.workflows")} rows={ordered(data.workflows, order)} jobs={false} />
                    <Table title={t("insight.jobs")} rows={ordered(data.jobList, order)} jobs />
                </>
            )}
        </div>
    );
}

function Tiles({ data }: { data: InsightView }) {
    const t = useTranslations("runners");
    const minutes = (ms: number) => String(Math.ceil(ms / 60_000));
    const tiles = [
        [t("insight.successRate"), percent(rate(data.runs))],
        [t("insight.columns.runs"), String(data.runs.total)],
        [t("insight.columns.p50"), duration(data.runs.p50)],
        [t("insight.columns.p95"), duration(data.runs.p95)],
        [t("insight.waitP50"), duration(data.jobs.waitP50)],
        [t("insight.waitP95"), duration(data.jobs.waitP95)],
        [t("insight.ownMinutes"), minutes(data.ownMs)],
        [t("insight.githubMinutes"), minutes(data.githubMs)]
    ];
    return (
        <dl className="grid grid-cols-2 gap-2 md:grid-cols-4">
            {tiles.map(([label, value]) => (
                <div key={label} className="min-w-0 rounded-lg border border-border px-3 py-2">
                    <dt className="truncate text-xs text-muted-foreground" title={label}>
                        {label}
                    </dt>
                    <dd className="text-lg font-semibold">{value}</dd>
                </div>
            ))}
        </dl>
    );
}

const SERIES = [
    { key: "success", tone: "bg-success" },
    { key: "failure", tone: "bg-danger" },
    { key: "other", tone: "bg-muted-foreground" }
] as const;

/** One stacked bar a day, days with no runs included. */
function Chart({ days, period }: { days: DayFigures[]; period: number }) {
    const t = useTranslations("runners");
    const held = new Map(days.map((entry) => [entry.day, entry]));
    const today = Date.now();
    const bars = Array.from({ length: period }, (_, index) => {
        const day = new Date(today - (period - 1 - index) * 86_400_000).toISOString().slice(0, 10);
        const entry = held.get(day) ?? { day, total: 0, success: 0, failure: 0 };
        return { ...entry, other: entry.total - entry.success - entry.failure };
    });
    const most = Math.max(1, ...bars.map((bar) => bar.total));
    return (
        <figure className="flex flex-col gap-2 rounded-lg border border-border p-3">
            <figcaption className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                <span className="font-medium">{t("insight.perDay")}</span>
                {SERIES.map(({ key, tone }) => (
                    <span key={key} className="flex items-center gap-1 text-muted-foreground">
                        <span aria-hidden className={`size-2 rounded-sm ${tone}`} />
                        {t(`insight.series.${key}`)}
                    </span>
                ))}
                <span className="ms-auto text-muted-foreground tabular-nums">{t("insight.peak", { count: most })}</span>
            </figcaption>
            <div className="flex h-32 items-end gap-0.5 border-b border-border" role="img" aria-label={t("insight.perDay")}>
                {bars.map((bar) => (
                    <div
                        key={bar.day}
                        className="flex h-full min-w-0 flex-1 flex-col-reverse gap-px"
                        title={t("insight.dayTitle", {
                            day: bar.day,
                            success: bar.success,
                            failure: bar.failure,
                            other: bar.other
                        })}
                    >
                        {SERIES.map(({ key, tone }) =>
                            bar[key] > 0 ? (
                                <span
                                    key={key}
                                    className={`w-full last:rounded-t ${tone}`}
                                    style={{ height: `${(bar[key] / most) * 100}%` }}
                                />
                            ) : null
                        )}
                    </div>
                ))}
            </div>
            <div className="flex justify-between text-xs text-muted-foreground tabular-nums">
                <span>{bars[0]?.day}</span>
                <span>{bars.at(-1)?.day}</span>
            </div>
        </figure>
    );
}

function Table({ title, rows, jobs }: { title: string; rows: Figures[]; jobs: boolean }) {
    const t = useTranslations("runners");
    if (!rows.length) return null;
    return (
        <section className="flex flex-col gap-1">
            <h2 className="text-sm font-medium">{title}</h2>
            <div className="max-h-96 overflow-auto overscroll-contain rounded-lg border border-border">
                <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-background text-start text-muted-foreground">
                        <tr>
                            <th className="px-3 py-2 font-medium">{t(jobs ? "insight.job" : "insight.workflow")}</th>
                            {COLUMNS.map((name) => (
                                <th key={name} className="px-3 py-2 text-end font-medium">
                                    {t(`insight.columns.${name}`)}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                        {rows.map((row) => {
                            const name = jobs ? `${row.workflow} / ${row.job}` : row.workflow;
                            return (
                                <tr key={JSON.stringify([row.workflow, row.job])}>
                                    <td className="max-w-64 truncate px-3 py-2" title={name}>
                                        {name}
                                    </td>
                                    {cells(row, jobs).map((value, index) => (
                                        <td key={COLUMNS[index]} className="px-3 py-2 text-end tabular-nums">
                                            {value}
                                        </td>
                                    ))}
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
        </section>
    );
}
