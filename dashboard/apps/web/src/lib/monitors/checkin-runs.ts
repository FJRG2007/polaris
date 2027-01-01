/**
 * What a watched job reports, and the history of its runs.
 *
 * One row per run: `running` between a start and its finish, then `ok` or
 * `failed`; `missed` for an expected time that went by with nothing; and
 * `unfinished` for a run that started and never said how it ended. A run that
 * arrived past its time keeps its result and is marked late.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { isLate, type CheckinState } from "./checkins";

/** A job that reports more often than this with the same news writes nothing. */
const BEAT_FLOOR_MS = 5000;
/** A push address's secret: 32 random bytes, base64url. */
export const PUSH_TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** Runs the screen lists, and runs kept per monitor. */
const LISTED_RUNS = 20;
export const RUNS_KEPT = 500;
export const RUN_RETENTION_MS = 90 * 86_400_000;

export type PingSignal = "start" | "ok" | "fail";

export interface CheckinRun {
    readonly id: string;
    readonly at: string;
    readonly outcome: string;
    readonly late: boolean;
    readonly durationMs: number | null;
}

/**
 * Records a ping for the monitor holding `token`; false when none does.
 */
export async function recordPing(
    token: string,
    signal: PingSignal,
    now = new Date()
): Promise<boolean> {
    if (!PUSH_TOKEN.test(token)) return false;
    const check = await prisma.statusCheck.findUnique({
        where: { pushToken: token },
        select: {
            id: true,
            kind: true,
            enabled: true,
            cron: true,
            timeZone: true,
            intervalSec: true,
            graceSec: true,
            armedAt: true,
            beatDown: true,
            lastBeatAt: true,
            lastStatus: true,
            runStartedAt: true,
            missedFor: true
        }
    });
    if (!check || check.kind !== "push") return false;
    const state: CheckinState = check;
    const open = check.runStartedAt;
    const late = check.enabled && isLate(state, now);
    const recent = (at: Date | null) =>
        at !== null && now.getTime() - at.getTime() < BEAT_FLOOR_MS;
    const down = signal === "fail";
    if (signal === "start") {
        if (recent(open)) return true;
    } else if (!open && check.beatDown === down && recent(check.lastBeatAt)) {
        return true;
    }
    // Written only where the run is still as it was read, so two pings at once
    // open or close it once.
    const claimed = await prisma.statusCheck.updateMany({
        where: { id: check.id, runStartedAt: open, lastBeatAt: check.lastBeatAt },
        data:
            signal === "start"
                ? { runStartedAt: now, missedFor: null, nextRunAt: now }
                : {
                      lastBeatAt: now,
                      beatDown: down,
                      runStartedAt: null,
                      missedFor: null,
                      // News that changes the state is judged on the next pass.
                      ...((down ? check.lastStatus !== "down" : check.lastStatus !== "up")
                          ? { nextRunAt: now }
                          : {})
                  }
    });
    if (claimed.count === 0) return true;
    // The time it was marked missed for is this one, arriving late.
    if (late && check.missedFor) {
        await prisma.statusRun.deleteMany({
            where: { checkId: check.id, outcome: "missed", at: check.missedFor }
        });
    }
    if (signal === "start") {
        await recordUnfinished(check.id);
        await prisma.statusRun.create({
            data: { checkId: check.id, at: now, outcome: "running", late }
        });
        return true;
    }
    const outcome = down ? "failed" : "ok";
    if (open) {
        const took = now.getTime() - open.getTime();
        // By its start, so a run already given up on is finished, not doubled.
        const closed = await prisma.statusRun.updateMany({
            where: { checkId: check.id, at: open },
            data: {
                outcome,
                durationMs: Math.min(took, 2_000_000_000),
                ...(took > check.graceSec * 1000 ? { late: true } : {})
            }
        });
        if (closed.count > 0) return true;
    }
    await prisma.statusRun.create({ data: { checkId: check.id, at: now, outcome, late } });
    return true;
}

/** Writes the expected times that went by, and remembers the last of them. */
export async function recordMissed(checkId: string, slots: readonly Date[]): Promise<void> {
    await prisma.$transaction([
        prisma.statusRun.createMany({
            data: slots.map((at) => ({ checkId, at, outcome: "missed" }))
        }),
        prisma.statusCheck.update({
            where: { id: checkId },
            data: { missedFor: slots[slots.length - 1] }
        })
    ]);
}

/** Closes any run still open as one that never finished. */
export async function recordUnfinished(checkId: string): Promise<void> {
    await prisma.statusRun.updateMany({
        where: { checkId, outcome: "running" },
        data: { outcome: "unfinished" }
    });
}

export async function checkinRuns(checkId: string): Promise<CheckinRun[]> {
    const rows = await prisma.statusRun.findMany({
        where: { checkId },
        orderBy: { at: "desc" },
        take: LISTED_RUNS,
        select: { id: true, at: true, outcome: true, late: true, durationMs: true }
    });
    return rows.map((row) => ({ ...row, at: row.at.toISOString() }));
}

/** Drops runs past their age, and all but the newest of each monitor. */
export async function pruneRuns(now = new Date()): Promise<void> {
    await prisma.statusRun.deleteMany({
        where: { at: { lt: new Date(now.getTime() - RUN_RETENTION_MS) } }
    });
    await prisma.$executeRaw`
        DELETE FROM "StatusRun" WHERE "id" IN (
            SELECT "id" FROM (
                SELECT "id", row_number() OVER (PARTITION BY "checkId" ORDER BY "at" DESC) AS n
                FROM "StatusRun"
            ) ranked WHERE ranked.n > ${RUNS_KEPT}
        )`;
}
