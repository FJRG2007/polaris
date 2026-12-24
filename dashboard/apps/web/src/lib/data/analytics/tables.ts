/**
 * Size and activity per table and per index, biggest first.
 *
 * `pg_total_relation_size` is heap plus indexes plus out-of-line storage, which is
 * what a table actually costs; the three parts are read separately so the screen
 * can show where the room is. The counters are the statistics collector's, so they
 * start over when somebody resets statistics or the server crashes: they are a
 * picture of use since then, and the screen says so.
 */

import * as judge from "./judge";
import * as rows from "./postgres";
import type { TablesReport } from "./types";

const SYSTEM_SCHEMAS = "n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\\_%'";

const TABLES_SQL = `SELECT n.nspname AS schema, c.relname AS name,
        pg_total_relation_size(c.oid) AS total,
        pg_relation_size(c.oid) AS heap,
        pg_indexes_size(c.oid) AS idx,
        coalesce(pg_total_relation_size(nullif(c.reltoastrelid, 0)), 0) AS toast,
        CASE WHEN c.reltuples < 0 THEN NULL ELSE c.reltuples::bigint END AS est,
        s.n_live_tup, s.n_dead_tup, s.seq_scan, s.idx_scan,
        s.seq_tup_read, s.idx_tup_fetch,
        s.n_tup_ins, s.n_tup_upd, s.n_tup_del, s.n_tup_hot_upd,
        s.last_vacuum, s.last_autovacuum, s.last_analyze, s.last_autoanalyze,
        io.heap_blks_read, io.heap_blks_hit, io.idx_blks_read, io.idx_blks_hit
   FROM pg_class c
   JOIN pg_namespace n ON n.oid = c.relnamespace
   LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
   LEFT JOIN pg_statio_user_tables io ON io.relid = c.oid
  WHERE c.relkind IN ('r', 'p', 'm') AND ${SYSTEM_SCHEMAS}
  ORDER BY total DESC
  LIMIT ${rows.TABLE_LIMIT + 1}`;

const INDEXES_SQL = `SELECT s.schemaname AS schema, s.relname AS tbl, s.indexrelname AS name,
        pg_relation_size(s.indexrelid) AS bytes, s.idx_scan, s.idx_tup_read,
        i.indisunique, i.indisprimary
   FROM pg_stat_user_indexes s
   JOIN pg_index i ON i.indexrelid = s.indexrelid
  ORDER BY bytes DESC
  LIMIT ${rows.INDEX_LIMIT}`;

export async function readTables(query: rows.Query): Promise<TablesReport> {
    const tableRows = rows.objects((await query(TABLES_SQL))[0]);
    const indexRows = rows.objects((await query(INDEXES_SQL))[0]);
    const [size] = rows.objects(
        (await query("SELECT pg_database_size(current_database()) AS size"))[0]
    );

    const tables = tableRows.slice(0, rows.TABLE_LIMIT).map((row) => {
        const heapBytes = rows.num(row.heap);
        const indexBytes = rows.num(row.idx);
        const live = rows.maybe(row.n_live_tup);
        const dead = rows.maybe(row.n_dead_tup);
        const weight = judge.tableWeight({ heapBytes, indexBytes, live, dead });
        const seq = rows.num(row.seq_scan);
        const idx = rows.num(row.idx_scan);
        return {
            schema: String(row.schema ?? ""),
            name: String(row.name ?? ""),
            totalBytes: rows.num(row.total),
            heapBytes,
            indexBytes,
            toastBytes: rows.num(row.toast),
            rows: rows.maybe(row.est),
            live,
            dead,
            seqScans: seq,
            idxScans: idx,
            idxShare: judge.indexScanShare(seq, idx),
            rowsSeqRead: rows.num(row.seq_tup_read),
            rowsIdxFetched: rows.num(row.idx_tup_fetch),
            inserted: rows.num(row.n_tup_ins),
            updated: rows.num(row.n_tup_upd),
            deleted: rows.num(row.n_tup_del),
            hotUpdated: rows.num(row.n_tup_hot_upd),
            heapHit: judge.hitPercent(rows.maybe(row.heap_blks_hit), rows.maybe(row.heap_blks_read)),
            idxHit: judge.hitPercent(rows.maybe(row.idx_blks_hit), rows.maybe(row.idx_blks_read)),
            lastVacuum: rows.iso(row.last_vacuum),
            lastAutovacuum: rows.iso(row.last_autovacuum),
            lastAnalyze: rows.iso(row.last_analyze),
            lastAutoanalyze: rows.iso(row.last_autoanalyze),
            attention: weight.level,
            reasons: weight.reasons
        };
    });

    return {
        databaseBytes: rows.num(size?.size),
        tables,
        truncated: tableRows.length > rows.TABLE_LIMIT,
        indexes: indexRows.map((row) => {
            const scans = rows.num(row.idx_scan);
            const unique = row.indisunique === true;
            const primary = row.indisprimary === true;
            return {
                schema: String(row.schema ?? ""),
                table: String(row.tbl ?? ""),
                name: String(row.name ?? ""),
                bytes: rows.num(row.bytes),
                scans,
                tuplesRead: rows.num(row.idx_tup_read),
                unique,
                primary,
                unused: judge.indexUnused({ scans, unique, primary })
            };
        })
    };
}
