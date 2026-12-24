/**
 * Where statement statistics stand and, when they are recording, the slowest
 * statements by total time with the read and write totals beside them.
 *
 * A statement is shown in the engine's own normalized form - literals already
 * replaced by `$1` - so nothing here prints somebody's data back at them.
 */

import * as judge from "./judge";
import * as rows from "./postgres";
import type { StatementsReport } from "./types";

/** What Postgres prints in place of a statement this account may not see. */
const HIDDEN = "<insufficient privilege>";

export interface StatementsContext {
    /** A database Polaris runs, which it may restart to load the library. */
    readonly managed: boolean;
    /** The connection refuses writes, so the extension cannot be created. */
    readonly readOnly: boolean;
}

/** Create the extension in the database being looked at. */
export const CREATE_STATEMENTS_EXTENSION = "CREATE EXTENSION IF NOT EXISTS pg_stat_statements";

const EMPTY_KINDS = {
    read: { calls: 0, totalMs: 0, meanMs: null },
    write: { calls: 0, totalMs: 0, meanMs: null },
    other: { calls: 0, totalMs: 0, meanMs: null }
};

const without = (state: StatementsReport["state"], canEnable: boolean): StatementsReport => ({
    state,
    canEnable,
    statements: [],
    kinds: EMPTY_KINDS
});

export async function readStatements(
    query: rows.Query,
    context: StatementsContext
): Promise<StatementsReport> {
    const [probe] = rows.objects(
        (
            await query(
                `SELECT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_stat_statements') AS available,
                        EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements') AS installed,
                        ${rows.STATEMENTS_PROBE}`
            )
        )[0]
    );
    const available = probe?.available === true;
    const installed = probe?.installed === true;
    const loaded = probe?.loaded === true;

    if (!available && !installed) return without("missing", false);
    if (!loaded) {
        return context.managed
            ? without("restart", !context.readOnly)
            : without("preload", false);
    }
    if (!installed) {
        return context.readOnly ? without("readOnly", false) : without("install", true);
    }

    const cols = rows.statementTimeColumns(rows.num(probe?.version));
    let top: Record<string, unknown>[];
    let kinds: Record<string, unknown>[];
    try {
        top = rows.objects(
            (
                await query(
                    `SELECT query, calls, rows, ${cols.total} AS total, ${cols.mean} AS mean,
                            ${cols.stddev} AS stddev, ${cols.max} AS max,
                            shared_blks_hit, shared_blks_read,
                            sum(${cols.total}) OVER () AS grand
                       FROM pg_stat_statements
                      WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
                      ORDER BY ${cols.total} DESC
                      LIMIT ${rows.STATEMENT_LIMIT}`
                )
            )[0]
        );
        kinds = rows.objects(
            (
                await query(
                    `SELECT kind, coalesce(sum(calls), 0) AS calls, coalesce(sum(ms), 0) AS ms
                       FROM (SELECT calls, ${cols.total} AS ms, ${rows.KIND_CASE} AS kind
                               FROM pg_stat_statements
                              WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())) s
                      GROUP BY kind`
                )
            )[0]
        );
    } catch {
        return without("denied", false);
    }
    if (top.length > 0 && top.every((row) => String(row.query ?? "") === HIDDEN)) {
        return without("denied", false);
    }

    const tally = (kind: string) => {
        const row = kinds.find((entry) => entry.kind === kind);
        const calls = rows.num(row?.calls);
        const totalMs = rows.num(row?.ms);
        return { calls, totalMs, meanMs: calls > 0 ? totalMs / calls : null };
    };
    return {
        state: "ready",
        canEnable: false,
        kinds: { read: tally("read"), write: tally("write"), other: tally("other") },
        statements: top.map((row) => {
            const text = String(row.query ?? "");
            const mean = rows.num(row.mean);
            const stddev = rows.num(row.stddev);
            const max = rows.num(row.max);
            const grand = rows.num(row.grand);
            return {
                statement: rows.shorten(text),
                kind: judge.statementKind(text),
                calls: rows.num(row.calls),
                rows: rows.num(row.rows),
                totalMs: rows.num(row.total),
                meanMs: mean,
                stddevMs: stddev,
                maxMs: max,
                p95Ms: judge.estimateP95(mean, stddev, max),
                share: grand > 0 ? (rows.num(row.total) / grand) * 100 : 0,
                cacheHit: judge.hitPercent(
                    rows.maybe(row.shared_blks_hit),
                    rows.maybe(row.shared_blks_read)
                )
            };
        })
    };
}
