/**
 * The history, kept in Polaris's own database.
 *
 * Reuses the shape of the machine metrics store (raw readings, folded into hours,
 * pruned by age) but not its tables: those columns are CPU and memory, and a
 * database's counters are a different set that changes with the engine. Two small
 * tables hold them as JSON, which is cheap because nothing ever filters on what is
 * inside a reading - a chart reads a subject's rows for a window and the pure
 * arithmetic in `series.ts` does the rest.
 *
 * Bounded by construction: a minute of raw readings for two days is under three
 * thousand rows per watched database, and an hour of rollups for ninety days is
 * about two thousand, whatever the traffic.
 *
 * Server-only.
 */

import * as series from "./series";
import type { SampleReading } from "./postgres";
import { prisma, type Prisma } from "@polaris/db";

/** Raw readings are kept this long; the hours folded from them outlive them. */
export const RAW_RETENTION_MS = 48 * 3_600_000;
export const HOUR_RETENTION_MS = 90 * 24 * 3_600_000;
/** A database nobody has opened Activity on for this long stops being read. */
export const WATCH_TTL_MS = 14 * 24 * 3_600_000;

/** Most raw rows one chart reads: 48 hours at one a minute, with room to spare. */
const RAW_READ_LIMIT = 3200;
const HOUR_READ_LIMIT = 2200;

export interface WatchInput {
    readonly subject: string;
    readonly kind: "connection" | "managed";
    readonly userId: string;
    readonly ownerId: string;
}

/**
 * Note that somebody is looking, so the collector reads this database from now
 * on. Returns when it was last read, so the caller can ask for a reading
 * straight away on a first visit.
 */
export async function watch(input: WatchInput, now = new Date()): Promise<Date | null> {
    const row = await prisma.databaseWatch.upsert({
        where: { subject: input.subject },
        create: { ...input, lastViewedAt: now },
        update: { userId: input.userId, ownerId: input.ownerId, lastViewedAt: now, failures: 0 },
        select: { lastSampledAt: true }
    });
    return row.lastSampledAt;
}

export async function recordReading(
    subject: string,
    reading: SampleReading,
    now = new Date()
): Promise<void> {
    const ts = new Date(Math.floor(now.getTime() / 1000) * 1000);
    await prisma.databaseSample.upsert({
        where: { subject_resolution_ts: { subject, resolution: "raw", ts } },
        create: { subject, resolution: "raw", ts, values: reading as unknown as Prisma.InputJsonValue },
        update: {}
    });
    await prisma.databaseWatch
        .update({ where: { subject }, data: { lastSampledAt: now, failures: 0 } })
        .catch(() => undefined);
}

export async function recordFailure(subject: string): Promise<void> {
    await prisma.databaseWatch
        .update({ where: { subject }, data: { failures: { increment: 1 } } })
        .catch(() => undefined);
}

function asReading(value: Prisma.JsonValue): Pick<series.RawSample, "c" | "g"> {
    const object = (value ?? {}) as { c?: Record<string, number>; g?: Record<string, number> };
    return { c: object.c ?? {}, g: object.g ?? {} };
}

/** The raw readings from `from` on, oldest first. */
export async function readRaw(subject: string, from: Date): Promise<series.RawSample[]> {
    const rows = await prisma.databaseSample.findMany({
        where: { subject, resolution: "raw", ts: { gte: from } },
        orderBy: { ts: "asc" },
        take: RAW_READ_LIMIT,
        select: { ts: true, values: true }
    });
    return rows.map((row) => ({ ts: row.ts.getTime(), ...asReading(row.values) }));
}

/** The folded hours from `from` on, as intervals. */
export async function readHours(subject: string, from: Date): Promise<series.Interval[]> {
    const rows = await prisma.databaseSample.findMany({
        where: { subject, resolution: "hour", ts: { gte: from } },
        orderBy: { ts: "asc" },
        take: HOUR_READ_LIMIT,
        select: { ts: true, values: true }
    });
    return rows.map((row) =>
        series.intervalOfHour(row.ts.getTime(), row.values as unknown as series.HourRollup)
    );
}

/** Fold the hours that finished since the last time, from the raw readings still held. */
export async function rollup(subject: string, now = Date.now()): Promise<number> {
    const since = new Date(now - 12 * 3_600_000);
    const raw = await readRaw(subject, since);
    const hours = series.rollupHours(raw, now);
    for (const [start, folded] of hours) {
        const ts = new Date(start);
        const values = folded as unknown as Prisma.InputJsonValue;
        await prisma.databaseSample.upsert({
            where: { subject_resolution_ts: { subject, resolution: "hour", ts } },
            create: { subject, resolution: "hour", ts, values },
            update: { values }
        });
    }
    return hours.size;
}

/** Drop what has aged out, and the watches nobody has opened in a while. */
export async function prune(now = Date.now()): Promise<void> {
    await prisma.databaseSample.deleteMany({
        where: { resolution: "raw", ts: { lt: new Date(now - RAW_RETENTION_MS) } }
    });
    await prisma.databaseSample.deleteMany({
        where: { resolution: "hour", ts: { lt: new Date(now - HOUR_RETENTION_MS) } }
    });
    await prisma.databaseWatch.deleteMany({
        where: { lastViewedAt: { lt: new Date(now - WATCH_TTL_MS) } }
    });
}

/** The databases to read this minute: watched recently and not failing for long. */
export async function due(now = Date.now(), limit = 200) {
    return prisma.databaseWatch.findMany({
        where: { lastViewedAt: { gte: new Date(now - WATCH_TTL_MS) } },
        orderBy: { lastSampledAt: { sort: "asc", nulls: "first" } },
        take: limit
    });
}

export async function unwatch(subject: string): Promise<void> {
    await prisma.databaseWatch.deleteMany({ where: { subject } });
}
