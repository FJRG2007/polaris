/**
 * One monitor's history, and the heartbeats a push monitor receives.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { dayBars, dayKey, dayStart, HISTORY_DAYS, SAMPLE_RETENTION_MS, type DayBar } from "@polaris/core";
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
/** A service that reports more often than this writes nothing new. */
const BEAT_FLOOR_MS = 5000;
/** A push address's secret: 32 random bytes, base64url. */
export const PUSH_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export interface MonitorHistory {
    /** The last ninety days, one bar each. */
    readonly days: readonly DayBar[];
    readonly uptime: Record<UptimeWindow, number | null>;
    readonly latency: {
        readonly "24h": readonly LatencyPoint[];
        readonly "30d": readonly LatencyPoint[];
        readonly "90d": readonly LatencyPoint[];
    };
    readonly runs: readonly {
        readonly at: string;
        readonly ok: boolean;
        readonly latencyMs: number | null;
        readonly error: string | null;
    }[];
    readonly barOutages: readonly {
        readonly startedAt: string;
        readonly endedAt: string | null;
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
    const [samples, days, outages] = await Promise.all([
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
            take: BAR_OUTAGES,
            select: { id: true, startedAt: true, endedAt: true, error: true }
        })
    ]);
    return {
        days: dayBars(
            days.map((row) => ({ day: dayKey(row.day), total: row.total, up: row.up })),
            now
        ),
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
        // The list shows the newest; the bars name every one of these.
        barOutages: outages.map((outage) => ({
            startedAt: outage.startedAt.toISOString(),
            endedAt: outage.endedAt?.toISOString() ?? null,
            error: outage.error
        })),
        outages: outages.slice(0, RECENT_OUTAGES).map((outage) => ({
            id: outage.id,
            startedAt: outage.startedAt.toISOString(),
            endedAt: outage.endedAt?.toISOString() ?? null,
            error: outage.error
        }))
    };
}

/**
 * Records a beat for the monitor holding `token`; false when none does. A
 * service beating faster than the floor with the same news writes nothing.
 */
export async function recordBeat(token: string, down: boolean, now = new Date()): Promise<boolean> {
    if (!PUSH_TOKEN.test(token)) return false;
    const check = await prisma.statusCheck.findUnique({
        where: { pushToken: token },
        select: { id: true, kind: true, beatDown: true, lastBeatAt: true, lastStatus: true }
    });
    if (!check || check.kind !== "push") return false;
    const same = check.beatDown === down;
    if (same && check.lastBeatAt && now.getTime() - check.lastBeatAt.getTime() < BEAT_FLOOR_MS) {
        return true;
    }
    // News that changes the monitor's state is judged on the runner's next pass.
    const changes = down ? check.lastStatus !== "down" : check.lastStatus !== "up";
    await prisma.statusCheck.updateMany({
        where: { id: check.id },
        data: { lastBeatAt: now, beatDown: down, ...(changes ? { nextRunAt: now } : {}) }
    });
    return true;
}
