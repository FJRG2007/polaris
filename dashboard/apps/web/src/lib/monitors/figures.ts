/**
 * One monitor's figures: uptime over each window and the response time series.
 * Pure. The last day comes from single results; longer windows from the daily
 * rollups, whose unit is a whole UTC day.
 */

import { dayKey, dayStart, uptimePercent } from "@polaris/core";

export const UPTIME_WINDOWS = ["24h", "7d", "30d", "90d"] as const;
export type UptimeWindow = (typeof UPTIME_WINDOWS)[number];

export interface SampleRow {
    readonly at: Date;
    readonly ok: boolean;
    readonly latencyMs: number | null;
}

export interface DayRow {
    readonly day: Date;
    readonly total: number;
    readonly up: number;
    readonly latencySum: number;
}

export interface LatencyPoint {
    readonly t: number;
    readonly v: number | null;
}

const DAY_MS = 86_400_000;
const STEP_MS = 10 * 60 * 1000;

export function uptimeWindows(
    samples: readonly SampleRow[],
    days: readonly DayRow[],
    now: Date
): Record<UptimeWindow, number | null> {
    const over = (count: number) => {
        const since = dayStart(now).getTime() - (count - 1) * DAY_MS;
        return uptimePercent(
            days
                .filter((row) => row.day.getTime() >= since)
                .map((row) => ({ day: dayKey(row.day), total: row.total, up: row.up }))
        );
    };
    const recent = samples.filter((row) => row.at.getTime() > now.getTime() - DAY_MS);
    const up = recent.filter((row) => row.ok).length;
    return {
        "24h": recent.length ? Math.floor((up / recent.length) * 10_000) / 100 : null,
        "7d": over(7),
        "30d": over(30),
        "90d": over(90)
    };
}

/** The last day's response times, averaged into ten-minute steps. Failed runs
 *  leave a gap rather than a figure. */
export function recentLatency(samples: readonly SampleRow[], now: Date): LatencyPoint[] {
    const from = now.getTime() - DAY_MS;
    const sums = Array.from({ length: DAY_MS / STEP_MS }, () => ({ sum: 0, count: 0 }));
    for (const row of samples) {
        if (!row.ok || row.latencyMs === null || row.at.getTime() < from) continue;
        const index = Math.floor((row.at.getTime() - from) / STEP_MS);
        const bucket = sums[Math.min(sums.length - 1, index)]!;
        bucket.sum += row.latencyMs;
        bucket.count += 1;
    }
    return sums.map((bucket, index) => ({
        t: from + index * STEP_MS,
        v: bucket.count ? Math.round(bucket.sum / bucket.count) : null
    }));
}

/** Each day's average response time over the last `count` days. */
export function dailyLatency(days: readonly DayRow[], now: Date, count: number): LatencyPoint[] {
    const by = new Map(days.map((row) => [dayKey(row.day), row]));
    const today = dayStart(now).getTime();
    return Array.from({ length: count }, (_, index) => {
        const t = today - (count - 1 - index) * DAY_MS;
        const row = by.get(dayKey(new Date(t)));
        const v = row && row.up > 0 && row.latencySum > 0 ? row.latencySum / row.up : null;
        return { t, v: v === null ? null : Math.round(v) };
    });
}
