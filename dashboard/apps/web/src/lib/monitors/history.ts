/**
 * One monitor's history.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { checkinRuns, type CheckinRun } from "./checkin-runs";
import { dayStart, HISTORY_DAYS, SAMPLE_RETENTION_MS } from "@polaris/core";
import {
    dailyLatency,
    recentLatency,
    uptimeWindows,
    type LatencyPoint,
    type UptimeWindow
} from "./figures";

/** How many single runs and outages the screen lists. */
const RECENT_RUNS = 20;
const RECENT_OUTAGES = 50;

export interface MonitorHistory {
    readonly uptime: Record<UptimeWindow, number | null>;
    readonly latency: {
        readonly "24h": readonly LatencyPoint[];
        readonly "30d": readonly LatencyPoint[];
        readonly "90d": readonly LatencyPoint[];
    };
    /** What a watched job reported, newest first. */
    readonly checkins: readonly CheckinRun[];
    readonly runs: readonly {
        readonly at: string;
        readonly ok: boolean;
        readonly latencyMs: number | null;
        readonly error: string | null;
    }[];
    readonly outages: readonly {
        readonly id: string;
        readonly startedAt: string;
        readonly endedAt: string | null;
        readonly error: string | null;
    }[];
}

export async function monitorHistory(checkId: string, now = new Date()): Promise<MonitorHistory> {
    const [samples, days, outages, checkins] = await Promise.all([
        // A day of runs every thirty seconds is under three thousand rows.
        prisma.statusSample.findMany({
            where: { checkId, at: { gt: new Date(now.getTime() - SAMPLE_RETENTION_MS) } },
            orderBy: { at: "desc" },
            take: 3000,
            select: { at: true, ok: true, latencyMs: true, error: true }
        }),
        prisma.statusDay.findMany({
            where: {
                checkId,
                day: { gte: new Date(dayStart(now).getTime() - (HISTORY_DAYS - 1) * 86_400_000) }
            },
            select: { day: true, total: true, up: true, latencySum: true }
        }),
        prisma.monitorOutage.findMany({
            where: { checkId },
            orderBy: { startedAt: "desc" },
            take: RECENT_OUTAGES,
            select: { id: true, startedAt: true, endedAt: true, error: true }
        }),
        checkinRuns(checkId)
    ]);
    return {
        checkins,
        uptime: uptimeWindows(samples, days, now),
        latency: {
            "24h": recentLatency(samples, now),
            "30d": dailyLatency(days, now, 30),
            "90d": dailyLatency(days, now, 90)
        },
        runs: samples.slice(0, RECENT_RUNS).map((run) => ({
            at: run.at.toISOString(),
            ok: run.ok,
            latencyMs: run.latencyMs,
            error: run.error
        })),
        outages: outages.map((outage) => ({
            id: outage.id,
            startedAt: outage.startedAt.toISOString(),
            endedAt: outage.endedAt?.toISOString() ?? null,
            error: outage.error
        }))
    };
}
