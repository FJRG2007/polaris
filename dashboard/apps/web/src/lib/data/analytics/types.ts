/**
 * The shapes the Activity screen is drawn from. Types only, so the browser can
 * import them without pulling a database client in with them.
 */

import type { SeriesPoint, RangeKey } from "./series";

export type { SeriesPoint, RangeKey };

import type { Attention, StatementKind } from "./judge";

export type { Attention, StatementKind };

export interface TableRow {
    readonly schema: string;
    readonly name: string;
    readonly totalBytes: number;
    readonly heapBytes: number;
    readonly indexBytes: number;
    readonly toastBytes: number;
    /** The planner's estimate; null before the table was ever analyzed. */
    readonly rows: number | null;
    readonly live: number | null;
    readonly dead: number | null;
    readonly seqScans: number;
    readonly idxScans: number;
    /** Share of scans that used an index, 0..100. */
    readonly idxShare: number | null;
    readonly rowsSeqRead: number;
    readonly rowsIdxFetched: number;
    readonly inserted: number;
    readonly updated: number;
    readonly deleted: number;
    readonly hotUpdated: number;
    /** Table blocks served from memory, 0..100. */
    readonly heapHit: number | null;
    readonly idxHit: number | null;
    readonly lastVacuum: string | null;
    readonly lastAutovacuum: string | null;
    readonly lastAnalyze: string | null;
    readonly lastAutoanalyze: string | null;
    readonly attention: Attention;
    readonly reasons: readonly ("indexes" | "dead")[];
}

export interface IndexRow {
    readonly schema: string;
    readonly table: string;
    readonly name: string;
    readonly bytes: number;
    readonly scans: number;
    readonly tuplesRead: number;
    readonly unique: boolean;
    readonly primary: boolean;
    readonly unused: boolean;
}

export interface TablesReport {
    readonly databaseBytes: number;
    readonly tables: TableRow[];
    readonly indexes: IndexRow[];
    /** True when more tables exist than are listed. */
    readonly truncated: boolean;
}

export interface StatementRow {
    readonly statement: string;
    readonly kind: StatementKind;
    readonly calls: number;
    readonly rows: number;
    readonly totalMs: number;
    readonly meanMs: number;
    readonly stddevMs: number;
    readonly maxMs: number;
    /** Estimated from mean and spread, not measured. */
    readonly p95Ms: number;
    /** Share of all statement time, 0..100. */
    readonly share: number;
    readonly cacheHit: number | null;
}

/**
 * Where statement statistics stand, as a state the screen words itself.
 *
 * - `ready`: recording and readable.
 * - `install`: the library is loaded and only the extension is missing, which
 *   Polaris can create in one statement.
 * - `restart`: the library is not loaded; on a database Polaris runs it can load
 *   it, which restarts the database.
 * - `preload`: the library is not loaded and the server is not Polaris's to
 *   restart; the setting that has to change is named.
 * - `missing`: the server does not ship the extension at all.
 * - `readOnly`: it could be created, but this connection is read-only.
 * - `denied`: recording, but this account may not read it.
 */
export type StatementsState =
    | "ready"
    | "install"
    | "restart"
    | "preload"
    | "missing"
    | "readOnly"
    | "denied";

export interface StatementsReport {
    readonly state: StatementsState;
    readonly statements: StatementRow[];
    /** Totals across every recorded statement, by kind. */
    readonly kinds: Record<StatementKind, { calls: number; totalMs: number; meanMs: number | null }>;
    /** Whether Polaris can turn this on for this database from the screen. */
    readonly canEnable: boolean;
}

export interface SeriesReport {
    readonly engine: string;
    /** False for an engine with no Activity history; the section hides. */
    readonly supported: boolean;
    readonly range: RangeKey;
    readonly from: number;
    readonly to: number;
    readonly points: SeriesPoint[];
    readonly totals: SeriesPoint | null;
    /** Readings taken inside the window, so the screen can say "still collecting". */
    readonly readings: number;
}

export type EnableOutcome = { done: true } | { done: false; failure: "privilege" | "unavailable" };
