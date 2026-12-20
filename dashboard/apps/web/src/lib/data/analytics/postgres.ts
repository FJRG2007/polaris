/**
 * What the Activity screen asks a PostgreSQL database.
 *
 * Every function takes a `Query` rather than a driver and every statement is a
 * read: the catalog and the statistics views, never the user's tables. Each is
 * bounded by a `LIMIT` and runs under a short statement timeout, so opening this
 * screen on a database with a hundred thousand tables costs a few seconds at
 * worst instead of the thirty a typed statement is allowed.
 *
 * Three regions, three calls: the **sample** (counters the history is built
 * from), the **tables** (size and activity per table and per index) and the
 * **statements** (latency per normalized statement). A region is one round of
 * statements sent together, so the screen never waits on a waterfall.
 */

import type { QueryResult } from "../driver";
import * as judge from "./judge";

/** Sends statements and brings back their results, with the timeout applied. */
export type Query = (statements: string) => Promise<QueryResult[]>;

/** How many tables and indexes one reading lists, biggest first. */
export const TABLE_LIMIT = 100;
export const INDEX_LIMIT = 100;
/** How many statements one reading lists. */
export const STATEMENT_LIMIT = 25;

/** The longest a statement may run on the user's database for this screen. */
export const ANALYTICS_TIMEOUT_MS = 8000;

const STATEMENT_CHARS = 240;

export const num = (value: unknown): number => {
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
};

export const maybe = (value: unknown): number | null => {
    if (value === null || value === undefined) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

export const iso = (value: unknown): string | null => {
    if (value === null || value === undefined) return null;
    const date = value instanceof Date ? value : new Date(String(value));
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

/** A result's rows as objects keyed by column name. */
export function objects(result: QueryResult | undefined): Record<string, unknown>[] {
    if (!result) return [];
    return result.rows.map((row) => {
        const out: Record<string, unknown> = {};
        result.columns.forEach((column, index) => {
            out[column] = row[index];
        });
        return out;
    });
}

export function shorten(statement: string): string {
    const oneLine = statement.replace(/\s+/g, " ").trim();
    return oneLine.length > STATEMENT_CHARS ? `${oneLine.slice(0, STATEMENT_CHARS)}...` : oneLine;
}

/* --------------------------------------------------------------------------
 * The sample.
 * ----------------------------------------------------------------------- */

export interface SampleReading {
    readonly c: Record<string, number>;
    readonly g: Record<string, number>;
}

/** The counters read straight from `pg_stat_database`, in the order stored. */
const COUNTERS = [
    "xact_commit",
    "xact_rollback",
    "blks_read",
    "blks_hit",
    "tup_returned",
    "tup_fetched",
    "tup_inserted",
    "tup_updated",
    "tup_deleted",
    "temp_files",
    "temp_bytes",
    "deadlocks"
] as const;

/** Whether the statements view exists in this database, and how its columns are named. */
export const STATEMENTS_PROBE = `to_regclass('pg_stat_statements') IS NOT NULL AS has_view,
       position('pg_stat_statements' in current_setting('shared_preload_libraries')) > 0 AS loaded,
       current_setting('server_version_num')::int AS version`;

/** The pattern text, ready to sit inside a quoted SQL literal. */
const literal = (pattern: string): string => pattern.replace(/'/g, "''");

/** The read-or-write split, computed by the database so nothing but four sums
 *  crosses the wire. Mirrors `statementKind` in `judge.ts`. */
export const KIND_CASE = `CASE
    WHEN query ~* '${literal(judge.WRITE_START)}' THEN 'write'
    WHEN query ~* '^\\s*with\\s' AND query ~* '${literal(judge.WRITE_IN_WITH)}' THEN 'write'
    WHEN query ~* '${literal(judge.READ_START)}' THEN 'read'
    ELSE 'other' END`;

export function statementTimeColumns(version: number): { total: string; mean: string; stddev: string; max: string } {
    return version >= 130000
        ? { total: "total_exec_time", mean: "mean_exec_time", stddev: "stddev_exec_time", max: "max_exec_time" }
        : { total: "total_time", mean: "mean_time", stddev: "stddev_time", max: "max_time" };
}


/**
 * One reading of the counters the history is built from.
 *
 * Two statements at most: the database's own counters (and whether statement
 * statistics can be asked), then the read/write totals only when they can, so a
 * database without the extension is not sent a query that fails and lands in its
 * error log every minute.
 */
export async function readSample(query: Query): Promise<SampleReading> {
    const [stat] = objects(
        (
            await query(
                `SELECT ${COUNTERS.join(", ")}, numbackends,
                        pg_database_size(current_database()) AS size,
                        (SELECT count(*) FROM pg_stat_activity
                          WHERE state = 'active' AND datname = current_database()) AS active,
                        ${STATEMENTS_PROBE}
                   FROM pg_stat_database WHERE datname = current_database()`
            )
        )[0]
    );
    if (!stat) return { c: {}, g: {} };
    const c: Record<string, number> = {};
    for (const key of COUNTERS) c[key] = num(stat[key]);
    const g: Record<string, number> = {
        clients: num(stat.numbackends),
        active: num(stat.active),
        size: num(stat.size)
    };
    if (stat.has_view === true && stat.loaded === true) {
        const cols = statementTimeColumns(num(stat.version));
        try {
            const rows = objects(
                (
                    await query(
                        `SELECT kind, coalesce(sum(calls), 0) AS calls, coalesce(sum(ms), 0) AS ms
                           FROM (SELECT calls, ${cols.total} AS ms, ${KIND_CASE} AS kind
                                   FROM pg_stat_statements
                                  WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())) s
                          GROUP BY kind`
                    )
                )[0]
            );
            for (const kind of ["read", "write"]) {
                const row = rows.find((entry) => entry.kind === kind);
                c[`${kind}_calls`] = num(row?.calls);
                c[`${kind}_ms`] = num(row?.ms);
            }
        } catch {
            // Loaded but not readable by this account: the history simply has no
            // statement series, and the Statements region says why.
        }
    }
    return { c, g };
}
