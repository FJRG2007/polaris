/**
 * A page's metrics and its components' response times, as series to chart.
 * Grouping happens in the database, so a long period costs what a short one does.
 *
 * Server-only.
 */

import { emit } from "./webhooks";
import { prisma } from "@polaris/db";
import { StatusRefusal } from "./outcome";
import {
    bucketOf,
    stepMs,
    PERIOD_MS,
    type ChartPoint,
    type MetricInput,
    type Period
} from "../model/metrics";

export interface Chart {
    readonly id: string;
    readonly name: string;
    readonly unit: string;
    readonly decimals: number;
    readonly points: readonly ChartPoint[];
    readonly from: number;
    readonly to: number;
}

export interface MetricRow {
    readonly id: string;
    readonly name: string;
    readonly unit: string;
    readonly calc: string;
    readonly decimals: number;
    readonly visible: boolean;
    readonly period: string;
}

const ROW = {
    id: true,
    name: true,
    unit: true,
    calc: true,
    decimals: true,
    visible: true,
    period: true
} as const;

export async function listMetrics(pageId: string): Promise<MetricRow[]> {
    return prisma.statusMetric.findMany({
        where: { pageId },
        orderBy: { createdAt: "asc" },
        take: 50,
        select: ROW
    });
}

export async function saveMetric(id: string | null, input: MetricInput): Promise<{ id: string }> {
    const { pageId, ...data } = input;
    if (id) {
        const changed = await prisma.statusMetric.updateMany({ where: { id, pageId }, data });
        if (changed.count === 0) throw new StatusRefusal("errors.metricGone");
        return { id };
    }
    return prisma.statusMetric.create({ data: input, select: { id: true } });
}

export async function deleteMetric(pageId: string, id: string): Promise<void> {
    await prisma.statusMetric.deleteMany({ where: { id, pageId } });
}

export async function addPoint(id: string, value: number, at: Date | null): Promise<void> {
    const metric = await prisma.statusMetric.findUnique({
        where: { id },
        select: { pageId: true, name: true }
    });
    if (!metric) throw new StatusRefusal("errors.metricGone");
    const bucket = bucketOf(at ?? new Date());
    await prisma.statusMetricPoint.upsert({
        where: { metricId_at: { metricId: id, at: bucket } },
        create: { metricId: id, at: bucket, sum: value, count: 1 },
        update: { sum: { increment: value }, count: { increment: 1 } }
    });
    await emit(metric.pageId, "metric.point", { id, name: metric.name, value });
}

interface Grouped {
    at: Date;
    sum: number;
    count: number;
}

async function series(id: string, calc: string, period: Period, now: Date): Promise<ChartPoint[]> {
    const step = stepMs(period) / 1000;
    const since = new Date(now.getTime() - PERIOD_MS[period]);
    const rows = await prisma.$queryRaw<Grouped[]>`
        SELECT to_timestamp(floor(extract(epoch FROM "at") / ${step}) * ${step}) AT TIME ZONE 'UTC' AS "at",
               sum("sum")::float8 AS "sum",
               sum("count")::int AS "count"
        FROM "StatusMetricPoint"
        WHERE "metricId" = ${id}::uuid AND "at" >= ${since}
        GROUP BY 1
        ORDER BY 1`;
    return rows.map((row) => ({
        at: row.at.toISOString(),
        value: calc === "sum" ? row.sum : row.sum / row.count
    }));
}

/** The charts of the page's visible metrics, over one period. */
export async function metricCharts(
    slug: string,
    period: Period | null,
    now = new Date()
): Promise<Chart[]> {
    const metrics = await prisma.statusMetric.findMany({
        where: { visible: true, page: { slug } },
        orderBy: { createdAt: "asc" },
        take: 20,
        select: ROW
    });
    return Promise.all(
        metrics.map(async (metric) => {
            const shown = period ?? (metric.period as Period);
            return {
                id: metric.id,
                name: metric.name,
                unit: metric.unit,
                decimals: metric.decimals,
                from: now.getTime() - PERIOD_MS[shown],
                to: now.getTime(),
                points: await series(metric.id, metric.calc, shown, now)
            };
        })
    );
}

/**
 * Each shown component's response time: the runs of the last day, or a daily
 * average for longer periods.
 */
export async function latencyCharts(
    slug: string,
    period: Period,
    now = new Date()
): Promise<Chart[]> {
    const from = now.getTime() - PERIOD_MS[period];
    const components = await prisma.statusComponent.findMany({
        where: { hidden: false, page: { slug } },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        take: 50,
        select: { id: true, name: true, monitors: { select: { checkId: true } } }
    });
    return Promise.all(
        components.map(async (component) => {
            const checks = component.monitors.map((link) => link.checkId);
            const chart = { id: component.id, name: component.name, unit: "ms", decimals: 0 };
            if (period === "day") {
                const step = stepMs(period) / 1000;
                const rows = checks.length
                    ? await prisma.$queryRaw<Grouped[]>`
                        SELECT to_timestamp(floor(extract(epoch FROM "at") / ${step}) * ${step}) AT TIME ZONE 'UTC' AS "at",
                               sum("latencyMs")::float8 AS "sum",
                               count("latencyMs")::int AS "count"
                        FROM "StatusSample"
                        WHERE "checkId" = ANY(${checks}::uuid[]) AND "ok" AND "latencyMs" IS NOT NULL
                          AND "at" >= ${new Date(from)}
                        GROUP BY 1
                        ORDER BY 1`
                    : [];
                const points = rows.map((row) => ({
                    at: row.at.toISOString(),
                    value: row.sum / row.count
                }));
                return { ...chart, from, to: now.getTime(), points };
            }
            const days = await prisma.statusDay.groupBy({
                by: ["day"],
                where: { checkId: { in: checks }, day: { gte: new Date(from) } },
                _sum: { latencySum: true, up: true },
                orderBy: { day: "asc" }
            });
            const points = days
                .filter((row) => (row._sum.up ?? 0) > 0)
                .map((row) => ({
                    at: row.day.toISOString(),
                    value: (row._sum.latencySum ?? 0) / row._sum.up!
                }));
            return { ...chart, from, to: now.getTime(), points };
        })
    );
}

/** Drops points older than the longest period. */
export async function prunePoints(now = new Date()): Promise<void> {
    await prisma.statusMetricPoint.deleteMany({
        where: { at: { lt: new Date(now.getTime() - PERIOD_MS.quarter) } }
    });
}
