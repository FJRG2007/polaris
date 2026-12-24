/**
 * What the Activity screen asks for, per region, for a database already resolved
 * and authorized by the caller.
 *
 * Three regions, each answered on its own so the screen paints the ones that are
 * ready: the **series** (our own history table, never the user's database), the
 * **tables** and the **statements** (a bounded catalog read, coalesced and kept
 * for a few seconds so two open tabs and a refresh cost one query).
 *
 * Server-only.
 */

import * as store from "./store";
import * as pg from "./postgres";
import * as series from "./series";
import { boundedQuery } from "./run";
import { readTables } from "./tables";
import { coalescer } from "@/lib/coalesce";
import * as statements from "./statements";
import type { DataAddress } from "../driver";
import { addressKey, withDriver } from "../open";
import type { EnableOutcome, SeriesReport, StatementsReport, TablesReport } from "./types";

/** What identifies a database for the history, and who may read it. */
export interface Target {
    /** "c:<connection id>" or "m:<database id>". */
    readonly subject: string;
    readonly kind: "connection" | "managed";
    readonly userId: string;
    readonly ownerId: string;
    readonly address: DataAddress;
    /** The database Polaris runs, when it does: the one it may restart. */
    readonly managedId: string | null;
}

/** A reading older than this is topped up when somebody opens the screen. */
const STALE_MS = 90_000;

/** How long a table or statement read is reused. */
const REGION_TTL_MS = 15_000;

const tableReads = coalescer<TablesReport>({ ttlMs: REGION_TTL_MS, maxKeys: 500 });
const statementReads = coalescer<StatementsReport>({ ttlMs: REGION_TTL_MS, maxKeys: 500 });

const supported = (target: Target): boolean => target.address.engine === "postgres";

/** Take one reading now and file it. Never throws: a reading that fails is counted. */
export async function sampleNow(target: Target): Promise<boolean> {
    if (!supported(target)) return false;
    try {
        const reading = await withDriver(target.address, (driver) =>
            pg.readSample(boundedQuery(driver))
        );
        if (Object.keys(reading.c).length === 0) throw new Error("no counters");
        await store.recordReading(target.subject, reading);
        return true;
    } catch {
        await store.recordFailure(target.subject);
        return false;
    }
}

export async function readSeries(target: Target, range: series.RangeKey): Promise<SeriesReport> {
    const now = Date.now();
    const base = { engine: target.address.engine, range, from: now - series.RANGES[range].ms, to: now };
    if (!supported(target)) {
        return { ...base, supported: false, points: [], totals: null, readings: 0 };
    }
    const lastSampled = await store.watch({
        subject: target.subject,
        kind: target.kind,
        userId: target.userId,
        ownerId: target.ownerId
    });
    // A first visit, or one after the collector paused: take a reading now, in the
    // background, so the next poll has something to draw.
    if (!lastSampled || now - lastSampled.getTime() > STALE_MS) void sampleNow(target);

    const spec = series.RANGES[range];
    const from = new Date(base.from);
    let intervals: series.Interval[];
    let readings: number;
    if (spec.source === "raw") {
        const raw = await store.readRaw(target.subject, from);
        intervals = series.intervalsOf(raw);
        readings = raw.length;
    } else {
        const hours = await store.readHours(target.subject, from);
        // The hours not folded yet come from the raw readings after the last one.
        const cutoff = hours.reduce((latest, interval) => Math.max(latest, interval.t), 0);
        const raw = await store.readRaw(target.subject, new Date(Math.max(base.from, cutoff - 60_000)));
        const recent = series.intervalsOf(raw).filter((interval) => interval.t > cutoff);
        intervals = [...hours, ...recent];
        readings = hours.length + raw.length;
    }
    return {
        ...base,
        supported: true,
        points: series.seriesOf(intervals, base.from, now),
        totals: series.totalsOf(intervals.filter((interval) => interval.t >= base.from)),
        readings
    };
}

export async function readTablesFor(target: Target): Promise<TablesReport> {
    const key = `${addressKey(target.address) ?? target.subject}:tables`;
    return tableReads.run(key, () =>
        withDriver(target.address, (driver) => readTables(boundedQuery(driver)))
    );
}

export async function readStatementsFor(target: Target): Promise<StatementsReport> {
    const key = `${addressKey(target.address) ?? target.subject}:statements`;
    return statementReads.run(key, () =>
        withDriver(target.address, (driver) =>
            statements.readStatements(boundedQuery(driver), {
                managed: target.managedId !== null,
                readOnly: target.managedId === null && target.address.readOnly
            })
        )
    );
}

/**
 * Turn statement statistics on, by the one route that works for this database.
 *
 * A database Polaris runs is restarted with the library loaded (or only gets the
 * extension, where the library is already there). Any other database only gets
 * `CREATE EXTENSION`, which needs the library loaded already and an account
 * allowed to create it; when it is refused that is said as a state, not as the
 * engine's own wording.
 */
export async function enableStatements(
    target: Target,
    managed: (id: string) => Promise<void>
): Promise<EnableOutcome> {
    const current = await readStatementsFor(target);
    if (current.state === "ready") return { done: true };
    if (!current.canEnable) return { done: false, failure: "unavailable" };
    tableReads.forget();
    statementReads.forget();
    if (target.managedId) {
        await managed(target.managedId);
        return { done: true };
    }
    try {
        await withDriver(target.address, (driver) =>
            driver.run(statements.CREATE_STATEMENTS_EXTENSION)
        );
    } catch {
        return { done: false, failure: "privilege" };
    }
    return { done: true };
}
