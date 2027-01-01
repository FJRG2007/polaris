/**
 * What a chart of an application's metric asks, as the form, the link and the server all
 * check it. No database here: the screen reads this too.
 */

import { z } from "zod";
import { MEASURES, type Measure, type MetricKind } from "./metric-measures";

export const CHART_RANGES = { "1h": 3_600_000, "6h": 21_600_000, "1d": 86_400_000, "7d": 604_800_000, "30d": 2_592_000_000 } as const;
export type ChartRange = keyof typeof CHART_RANGES;
export const RANGE_KEYS = Object.keys(CHART_RANGES) as ChartRange[];

export const MAX_CHARTS = 100;
export const MAX_ALERT_MINUTES = 24 * 60;

export const chartQuerySchema = z.object({
    metric: z.string().trim().min(1).max(200),
    measure: z.enum(["avg", "max", "min", "sum", "rate", "total", "p50", "p95", "p99"]).nullable().default(null),
    /** A line per value of this label; null draws one. */
    by: z.string().trim().min(1).max(200).nullable().default(null),
    where: z
        .array(z.object({ label: z.string().min(1).max(200), value: z.string().max(200) }))
        .max(8)
        .default([])
});
export type ChartQuery = z.output<typeof chartQuerySchema>;

/** The measure to use: the one asked for when this kind has it, else what it opens on. */
export function measureFor(kind: MetricKind, wanted: string | null): Measure {
    const has: readonly Measure[] = MEASURES[kind];
    return has.find((one) => one === wanted) ?? has[0]!;
}

const STEPS_MINUTES = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440];
/** How wide a point of the chart is: at most about 200 of them, never finer than stored. */
export function stepFor(spanMs: number, grainMs: number): number {
    const found = STEPS_MINUTES.map((minutes) => minutes * 60_000).find(
        (step) => step >= grainMs && spanMs / step <= 200
    );
    return found ?? 86_400_000;
}

export const chartReadSchema = z.object({
    projectId: z.string().uuid(),
    query: chartQuerySchema,
    range: z.enum(RANGE_KEYS as [ChartRange, ...ChartRange[]]).default("1d")
});

export const alertSchema = z.object({
    when: z.enum(["above", "below"]),
    value: z.number().finite(),
    minutes: z.number().int().min(1).max(MAX_ALERT_MINUTES)
});
export type ChartAlert = z.output<typeof alertSchema>;

export const chartSchema = z.object({
    name: z.string().trim().min(1).max(80),
    /** The heading it sits under; none is the first group. */
    board: z.string().trim().max(60).default(""),
    query: chartQuerySchema,
    alert: alertSchema.nullable().default(null)
});
export type ChartInput = z.output<typeof chartSchema>;

export const saveChartSchema = z.object({
    projectId: z.string().uuid(),
    chartId: z.string().uuid().nullable().default(null),
    chart: chartSchema
});
export const chartRefSchema = z.object({ projectId: z.string().uuid(), chartId: z.string().uuid() });

export interface ChartView extends ChartInput {
    readonly id: string;
    /** Since when it has been past its limit, or null. */
    readonly alertingSince: string | null;
}
