/**
 * Release health: how many sessions and people each release was used by, and
 * how many of them crashed.
 *
 * Kept as counts, never as sessions. An SDK says a session started once (`init`)
 * and says it crashed once, so both counters move from what one report says and
 * nothing has to be remembered between two of them.
 */

import { prisma } from "@polaris/db";
import { createHash } from "node:crypto";

const DAY_MS = 24 * 60 * 60 * 1000;
/** More than this in a bucket, or in a whole request, is not a measurement. */
const MOST_COUNTED = 1_000_000;
/** Releases one request may speak of. An application reports the one it runs. */
const MOST_RELEASES = 5;
/** Distinct people one request may name. */
const MOST_USERS = 500;

export interface SessionCounts {
    total: number;
    crashed: number;
    /** Each person named, hashed, and whether one of their sessions crashed. */
    users: Map<string, boolean>;
}

export type SessionBatch = Map<string, SessionCounts>;

function record(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function count(value: unknown): number {
    return typeof value === "number" && value > 0 ? Math.min(MOST_COUNTED, Math.floor(value)) : 0;
}

function countsFor(batch: SessionBatch, attrs: unknown): SessionCounts | null {
    const release = record(attrs).release;
    // A session of no release says nothing about any release.
    if (typeof release !== "string" || !release) return null;
    const key = release.slice(0, 200);
    let counts = batch.get(key);
    if (!counts) {
        if (batch.size >= MOST_RELEASES) return null;
        counts = { total: 0, crashed: 0, users: new Map() };
        batch.set(key, counts);
    }
    return counts;
}

function named(counts: SessionCounts, did: unknown, crashed: boolean): void {
    if (typeof did !== "string" || !did) return;
    const hash = createHash("sha256").update(did.slice(0, 200), "utf8").digest("hex");
    if (!counts.users.has(hash) && counts.users.size >= MOST_USERS) return;
    counts.users.set(hash, crashed || counts.users.get(hash) === true);
}

/** Read one `session` or `sessions` envelope item into the request's counts. */
export function readSessions(batch: SessionBatch, type: "session" | "sessions", payload: unknown): void {
    const body = record(payload);
    const counts = countsFor(batch, body.attrs);
    if (!counts) return;
    if (type === "session") {
        const crashed = body.status === "crashed";
        if (body.init === true) counts.total += 1;
        if (crashed) counts.crashed += 1;
        named(counts, body.did, crashed);
        return;
    }
    const buckets = Array.isArray(body.aggregates) ? body.aggregates.slice(0, 1000) : [];
    for (const entry of buckets) {
        const bucket = record(entry);
        const crashed = count(bucket.crashed);
        counts.total += count(bucket.exited) + count(bucket.errored) + count(bucket.abnormal) + crashed;
        counts.crashed += crashed;
        named(counts, bucket.did, crashed > 0);
    }
    counts.total = Math.min(MOST_COUNTED, counts.total);
    counts.crashed = Math.min(counts.total, counts.crashed);
}

/** Add one request's sessions. Never throws. */
export async function recordSessions(projectId: string, batch: SessionBatch, now: Date): Promise<void> {
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    for (const [release, counts] of batch) {
        try {
            if (counts.total > 0 || counts.crashed > 0) {
                await prisma.telemetrySessionDay.upsert({
                    where: { projectId_release_day: { projectId, release, day } },
                    create: { projectId, release, day, total: counts.total, crashed: counts.crashed },
                    update: { total: { increment: counts.total }, crashed: { increment: counts.crashed } }
                });
            }
            if (counts.users.size === 0) continue;
            await prisma.telemetrySessionUser.createMany({
                data: [...counts.users].map(([userHash, crashed]) => ({ projectId, release, userHash, crashed, at: now })),
                skipDuplicates: true
            });
            const crashedUsers = [...counts.users].filter(([, crashed]) => crashed).map(([hash]) => hash);
            if (crashedUsers.length > 0) {
                await prisma.telemetrySessionUser.updateMany({
                    where: { projectId, release, userHash: { in: crashedUsers }, crashed: false },
                    data: { crashed: true }
                });
            }
        } catch (error) {
            console.error("polaris: could not count release sessions:", error);
        }
    }
}

export interface ReleaseHealth {
    readonly sessions: number;
    /** Share of sessions that did not crash, 0 to 100. */
    readonly crashFreeSessions: number | null;
    readonly users: number;
    readonly crashFreeUsers: number | null;
    readonly newIssues: number;
    readonly resolvedIssues: number;
}

/** A share that did not crash. Rounded down, so one crash in a million never
 *  reads as 100. */
export function crashFree(total: number, crashed: number): number | null {
    if (total <= 0) return null;
    return Math.floor((1 - Math.min(crashed, total) / total) * 1000) / 10;
}

export async function releaseHealth(
    projectId: string,
    releases: readonly string[]
): Promise<Map<string, ReleaseHealth>> {
    if (releases.length === 0) return new Map();
    const where = { projectId, release: { in: [...releases] } };
    const [sessions, users, crashedUsers, fresh, resolved] = await Promise.all([
        prisma.telemetrySessionDay.groupBy({ by: ["release"], where, _sum: { total: true, crashed: true } }),
        prisma.telemetrySessionUser.groupBy({ by: ["release"], where, _count: { _all: true } }),
        prisma.telemetrySessionUser.groupBy({ by: ["release"], where: { ...where, crashed: true }, _count: { _all: true } }),
        prisma.telemetryIssue.groupBy({
            by: ["firstRelease"],
            where: { projectId, firstRelease: { in: [...releases] } },
            _count: { _all: true }
        }),
        prisma.telemetryIssue.groupBy({
            by: ["resolvedInRelease"],
            where: { projectId, status: "resolved", resolvedInRelease: { in: [...releases] } },
            _count: { _all: true }
        })
    ]);
    return new Map(
        releases.map((release) => {
            const sum = sessions.find((row) => row.release === release)?._sum;
            const total = sum?.total ?? 0;
            const people = users.find((row) => row.release === release)?._count._all ?? 0;
            return [
                release,
                {
                    sessions: total,
                    crashFreeSessions: crashFree(total, sum?.crashed ?? 0),
                    users: people,
                    crashFreeUsers: crashFree(
                        people,
                        crashedUsers.find((row) => row.release === release)?._count._all ?? 0
                    ),
                    newIssues: fresh.find((row) => row.firstRelease === release)?._count._all ?? 0,
                    resolvedIssues: resolved.find((row) => row.resolvedInRelease === release)?._count._all ?? 0
                }
            ];
        })
    );
}

/** The releases sessions were reported for, newest first: a release nothing has
 *  failed in is the one most worth seeing. */
export async function sessionReleases(projectId: string): Promise<{ release: string; lastSeen: Date }[]> {
    const rows = await prisma.telemetrySessionDay.groupBy({
        by: ["release"],
        where: { projectId },
        _max: { day: true },
        orderBy: { _max: { day: "desc" } },
        take: 100
    });
    return rows.map((row) => ({ release: row.release, lastSeen: row._max.day ?? new Date(0) }));
}

export async function pruneSessions(projectId: string, retentionDays: number, now: Date): Promise<void> {
    // Health is compared across releases, so it is kept longer than events.
    const before = new Date(now.getTime() - Math.max(retentionDays, 90) * DAY_MS);
    await prisma.telemetrySessionDay.deleteMany({ where: { projectId, day: { lt: before } } });
    await prisma.telemetrySessionUser.deleteMany({ where: { projectId, at: { lt: before } } });
}
