/**
 * Shrinking the indexes of a table that keeps a rolling window of rows.
 *
 * A table that takes new rows all day and deletes its oldest every hour (logs,
 * samples) leaves its B-tree indexes mostly empty pages: vacuum makes the space
 * reusable but never gives it back, and keys that only ever grow never land in
 * the pages the old ones left. On lirio-0 `RuntimeLogLine` held 18 MB of text
 * under 311 MB of indexes. A rebuild packs them again.
 *
 * `REINDEX ... CONCURRENTLY` (PostgreSQL 12 and later) takes no lock that stops
 * reads or writes, so it is run from the job that prunes the table, only when
 * the indexes have grown well past the rows they index. On lirio-0 the
 * rebuild took 311 MB down to 40 MB in under a second. Server-only.
 */

import { prisma } from "@polaris/db";

/** Indexes this many times the table's own size are mostly empty pages. */
const BLOAT_RATIO = 4;
/** Below this the space is not worth a rebuild. */
const MIN_INDEX_BYTES = 64 * 1024 * 1024;
/** `REINDEX CONCURRENTLY` arrived in PostgreSQL 12. */
const MIN_SERVER_VERSION = 120_000;

/** Tables a rebuild may be asked for: a fixed list, never a name from input. */
export const ROLLING_TABLES = ["RuntimeLogLine", "MetricSample"] as const;
export type RollingTable = (typeof ROLLING_TABLES)[number];

export interface IndexSizes {
    readonly tableBytes: number;
    readonly indexBytes: number;
}

/** Whether indexes of this size are worth rebuilding. Pure. */
export function indexesBloated(sizes: IndexSizes): boolean {
    return (
        sizes.indexBytes >= MIN_INDEX_BYTES &&
        sizes.indexBytes > Math.max(sizes.tableBytes, 1) * BLOAT_RATIO
    );
}

/**
 * A concurrent rebuild that stopped half way (a restart, a cancel) leaves its
 * new index behind, invalid and named `<index>_ccnew`: written to on every
 * insert and read by nothing. Dropped before anything else is tried.
 */
async function dropUnfinishedRebuilds(table: RollingTable): Promise<void> {
    const leftovers = await prisma.$queryRaw<{ name: string }[]>`
        SELECT format('%I', c.relname) AS name
        FROM pg_index i
        JOIN pg_class c ON c.oid = i.indexrelid
        JOIN pg_class t ON t.oid = i.indrelid
        WHERE t.relname = ${table} AND NOT i.indisvalid AND c.relname LIKE '%ccnew%'`;
    // Each name is the catalog's own, quoted by format('%I').
    for (const one of leftovers) await prisma.$executeRawUnsafe(`DROP INDEX CONCURRENTLY IF EXISTS ${one.name}`);
}

/**
 * Rebuild the table's indexes when they are bloated. Answers whether it did.
 * Never throws: a rebuild that fails (another runner doing the same, an older
 * server) leaves the indexes as they were, which is only space.
 */
export async function rebuildBloatedIndexes(table: RollingTable): Promise<boolean> {
    if (!ROLLING_TABLES.includes(table)) return false;
    try {
        const quoted = `"${table}"`;
        const [row] = await prisma.$queryRaw<
            { version: number; table_bytes: bigint; index_bytes: bigint }[]
        >`SELECT current_setting('server_version_num')::int AS version,
                 pg_relation_size(${quoted}::regclass) AS table_bytes,
                 pg_indexes_size(${quoted}::regclass) AS index_bytes`;
        if (!row || row.version < MIN_SERVER_VERSION) return false;
        await dropUnfinishedRebuilds(table);
        const sizes = { tableBytes: Number(row.table_bytes), indexBytes: Number(row.index_bytes) };
        if (!indexesBloated(sizes)) return false;
        // The name is one of ROLLING_TABLES, checked above; an identifier cannot
        // be a bound parameter.
        await prisma.$executeRawUnsafe(`REINDEX TABLE CONCURRENTLY ${quoted}`);
        return true;
    } catch (error) {
        console.error(`polaris: could not rebuild the indexes of ${table}:`, error);
        return false;
    }
}
