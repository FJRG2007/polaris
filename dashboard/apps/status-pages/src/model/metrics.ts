/** Metrics: numbers a page shows over time. Pure. */

import { z } from "zod";

export const PERIODS = ["day", "week", "month", "quarter"] as const;
export type Period = (typeof PERIODS)[number];

export const PERIOD_MS: Readonly<Record<Period, number>> = {
    day: 86_400_000,
    week: 7 * 86_400_000,
    month: 30 * 86_400_000,
    quarter: 90 * 86_400_000
};

/** Points are folded into buckets this long as they arrive. */
export const BUCKET_MS = 5 * 60_000;
/** At most this many points are drawn, whatever the period. */
export const CHART_POINTS = 96;

export const CALCS = ["average", "sum"] as const;

export const metricInput = z.object({
    pageId: z.string().uuid(),
    name: z.string().trim().min(1).max(80),
    unit: z.string().trim().max(16).default(""),
    calc: z.enum(CALCS).default("average"),
    decimals: z.number().int().min(0).max(4).default(0),
    visible: z.boolean().default(true),
    period: z.enum(PERIODS).default("day")
});
export type MetricInput = z.infer<typeof metricInput>;

export const pointInput = z.object({
    value: z.number().finite(),
    // Null is now. Nothing older than what is kept, nor from the future.
    at: z.coerce
        .date()
        .refine((at) => at.getTime() <= Date.now() + 60_000)
        .refine((at) => at.getTime() >= Date.now() - PERIOD_MS.quarter)
        .nullable()
        .default(null)
});

export function periodOf(value: unknown, fallback: Period): Period {
    return PERIODS.find((period) => period === value) ?? fallback;
}

export function bucketOf(at: Date): Date {
    return new Date(Math.floor(at.getTime() / BUCKET_MS) * BUCKET_MS);
}

/** The width of one drawn point over a period, never finer than a bucket. */
export function stepMs(period: Period): number {
    return Math.max(BUCKET_MS, Math.ceil(PERIOD_MS[period] / CHART_POINTS / BUCKET_MS) * BUCKET_MS);
}

export interface ChartPoint {
    readonly at: string;
    readonly value: number;
}

/** The points of an SVG polyline, in a box `width` by `height`, zero at the foot. */
export function polyline(
    points: readonly ChartPoint[],
    from: number,
    to: number,
    width: number,
    height: number
): string {
    const top = Math.max(...points.map((point) => point.value), 0);
    const low = Math.min(...points.map((point) => point.value), 0);
    const range = top - low || 1;
    return points
        .map((point) => {
            const x = ((Date.parse(point.at) - from) / (to - from || 1)) * width;
            const y = height - ((point.value - low) / range) * height;
            return `${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .join(" ");
}
