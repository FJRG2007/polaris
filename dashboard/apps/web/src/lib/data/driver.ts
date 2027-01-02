/**
 * What a database looks like to the browser, whichever engine it is.
 *
 * One contract over five engines, deliberately narrow. Everything the screens do
 * is here - what is in it, what is in that, a page of rows, and a statement
 * somebody typed - and nothing else is, because every method added has to be
 * answered five times and answered honestly. An engine that cannot do one of
 * them says so through `shape` rather than by throwing at the point somebody
 * pressed the button.
 *
 * Three shapes, because a key-value store is not a table with the labels
 * changed and pretending otherwise is how a browser ends up lying about what it
 * is showing. A SQL engine has schemas, tables and columns; a document store has
 * databases and collections whose fields differ row to row; a key-value store
 * has numbered databases and keys with types. The screens branch on this once,
 * at the top, rather than each control guessing.
 *
 * Connections are opened for one call and closed after it. A pool held across
 * requests would be faster and would also mean a credential that was revoked, a
 * container that was replaced, or a session somebody ended still had a live
 * socket into somebody's database - which is the wrong trade for a tool that
 * exists to be pointed at production.
 */

import type { DataTls } from "./tls";
import type { DataTunnel } from "./tunnel";
import type { RedisValue } from "./drivers/redis";
import type { DbEngine } from "@polaris/core";
import type { RowDelete, RowInsert, RowWriteResult, TableDraft } from "./row-edit";

/** The engines the browser can open. The same set Polaris can provision, which
 *  is not a coincidence: a database Polaris made is the first thing anybody
 *  points this at. */
export type DataEngine = DbEngine;

/** How an engine is browsed, and therefore which screen is drawn for it. */
export type DataShape = "sql" | "document" | "keyvalue";

export const ENGINE_SHAPE: Readonly<Record<DataEngine, DataShape>> = {
    postgres: "sql",
    mysql: "sql",
    mariadb: "sql",
    mongo: "document",
    redis: "keyvalue"
};

/** Everything needed to reach one database, already resolved from wherever it
 *  was stored. Never logged, never returned to a browser. */
export interface DataAddress {
    readonly engine: DataEngine;
    readonly host: string;
    readonly port: number;
    /** The database to open on connect. A SQL engine needs one; Redis takes a
     *  number and Mongo can be told later. */
    readonly database?: string | null;
    readonly username?: string | null;
    readonly password?: string | null;
    /**
     * The database an account is defined in, when it is not the one being
     * opened. MongoDB only, where it is the difference between signing in and
     * being told the password is wrong: a database Polaris provisions has its
     * user inside that database, and an account somebody made by hand almost
     * always lives in `admin`, which is what the driver falls back to when this
     * is absent.
     */
    readonly authSource?: string | null;
    /** How the connection is encrypted and what its certificate is checked
     *  against (see `tls.ts`). */
    readonly tls: DataTls;
    /** Refuses anything that would write. Enforced by the driver, not by the
     *  screen: a statement box is a statement box. */
    readonly readOnly: boolean;
    /** The SSH tunnel the database is reached through, when it is not reached
     *  directly. `host` and `port` are then as the SSH server sees them. */
    readonly tunnel?: DataTunnel | null;
    /**
     * Kept to the one database it names, even on an engine whose connections can
     * open any database on the server. Set on Polaris' own database: the browser
     * is a window on what the instance stores, not on whatever else happens to
     * share its server.
     */
    readonly confined?: boolean;
    /** Opened by somebody its owner shared it with: the driver is held to what
     *  `borrowed.ts` lends, whoever's login it signs in with. */
    readonly borrowed?: boolean;
    /**
     * Whose connection this is, when it was resolved for one account's saved or
     * offered connection (`addressOf`). Set, calls on it share a held session
     * (`sessions.ts`) - never with another account, never with another id.
     * Absent, every call opens and closes its own, as a test of a draft does.
     */
    readonly session?: { readonly userId: string; readonly connectionId: string } | null;
}

/** A container of things: a schema, a database, a numbered Redis keyspace. */
export interface DataNamespace {
    readonly name: string;
    /** What to call it on screen, in this engine's own words. */
    readonly kind: "schema" | "database" | "keyspace";
    /** How many things are in it, when the engine says so cheaply. */
    readonly count?: number | null;
}

/** A thing rows are read from. */
export interface DataRelation {
    readonly name: string;
    readonly namespace: string | null;
    readonly kind: "table" | "view" | "collection" | "keys";
    /** An estimate, when the engine keeps one - and always drawn as one. Never a
     *  count(*) over a table nobody asked to count - that is a full scan
     *  somebody did not ask for. */
    readonly rows: number | null;
}

export interface DataColumn {
    readonly name: string;
    readonly type: string;
    readonly nullable: boolean;
    readonly primaryKey: boolean;
}

/** One page of rows, with the columns they were read under. */
export interface DataPage {
    readonly columns: readonly DataColumn[];
    readonly rows: readonly Record<string, unknown>[];
    /** The total the page came out of, when it is known without a scan. */
    readonly total: number | null;
    /** True when that total is the engine's estimate rather than a count. */
    readonly estimated?: boolean;
    /** A cursor for the next page, for an engine that pages by cursor rather
     *  than by offset (Redis). */
    readonly cursor?: string | null;
}

export interface RowQuery {
    readonly limit: number;
    readonly offset: number;
    /** A column to order by. Validated against the relation's own columns before
     *  it reaches a statement - it is an identifier, and identifiers cannot be
     *  parameters. */
    readonly orderBy?: string | null;
    readonly descending?: boolean;
    /** A substring somebody typed. Applied by the driver in the way that engine
     *  can do cheaply, or ignored when it cannot. */
    readonly filter?: string | null;
    /** Where to resume, for a cursor-paged engine. */
    readonly cursor?: string | null;
}

/** What running a statement answered. One entry per statement, because one box
 *  can hold several. */
export interface QueryResult {
    readonly statement: string;
    readonly columns: readonly string[];
    readonly rows: readonly (readonly unknown[])[];
    /** Rows changed, for a statement that changed some. Null for a read. */
    readonly affected: number | null;
    readonly ms: number;
    /** Anything the engine said that is not rows - a notice, a truncation. */
    readonly note?: string;
}

/**
 * One cell, changed in place.
 *
 * The row is identified by its primary key and by nothing else, which is the
 * whole safety of this: a WHERE built from whatever happened to be on screen
 * would match every row that looks the same, and "update the row I was pointing
 * at" would quietly become "update the four rows with that email address". A
 * table with no primary key is not editable here, and the grid says so rather
 * than offering an edit it cannot aim.
 *
 * The value is a parameter, never text spliced into a statement. Column and
 * table names are checked against the catalog the driver just read and then
 * quoted, which is the same rule every other read here follows.
 */
export interface CellEdit {
    readonly namespace: string | null;
    readonly relation: string;
    /** The column being written, by name. */
    readonly column: string;
    /** What to put in it. Null is SQL NULL; everything else goes in as a bound
     *  parameter and the engine decides how to read it against the column type. */
    readonly value: string | null;
    /** The primary key of the row, column by column. Must name every key column
     *  the table has, or the edit is refused before it is sent. */
    readonly key: Readonly<Record<string, unknown>>;
}

/** What an edit did. `changed` is what the engine says it touched, and anything
 *  other than one row is reported rather than assumed. */
export interface CellEditResult {
    readonly changed: number;
}

export interface DataDriver {
    readonly shape: DataShape;
    /** The engine's own version string, which doubles as the connection test. */
    version(): Promise<string>;
    namespaces(): Promise<DataNamespace[]>;
    /**
     * The other databases on the same server this account could open instead,
     * for an engine where a connection is bound to one database (Postgres). The
     * open one is always among them. Absent where the namespaces already are the
     * server's databases (MySQL, MongoDB) or there is no such thing (Redis).
     */
    databases?(): Promise<string[]>;
    relations(namespace: string | null): Promise<DataRelation[]>;
    columns(namespace: string | null, relation: string): Promise<DataColumn[]>;
    rows(namespace: string | null, relation: string, query: RowQuery): Promise<DataPage>;
    /** What one key holds. Only a key-value store has one. */
    value?(namespace: string | null, key: string): Promise<RedisValue>;
    /** Whatever somebody typed. Refused in its entirety when the connection is
     *  read-only and any of it writes. */
    run(statement: string): Promise<QueryResult[]>;
    /**
     * Change one cell of one row.
     *
     * Optional, and absent is the honest answer for an engine where "the row with
     * this primary key" is not a thing: a Redis key is a value rather than a row,
     * and a Mongo document is edited as a document. Those keep the panel that
     * already opens their value.
     */
    updateCell?(edit: CellEdit): Promise<CellEditResult>;
    /** Add one row, delete rows by primary key, create a table. Optional for the
     *  same reason `updateCell` is: a key-value store and a document store have
     *  no table to add a row to. The statements are `row-edit.ts`. */
    insertRow?(insert: RowInsert): Promise<RowWriteResult>;
    deleteRows?(removal: RowDelete): Promise<RowWriteResult>;
    createTable?(draft: TableDraft): Promise<void>;
    close(): Promise<void>;
}

/**
 * A LIKE pattern matching every schema Postgres owns.
 *
 * The backslash escapes the underscore, so this matches a literal `pg_` prefix
 * rather than "pg" followed by any character - without it, LIKE reads `_` as its
 * own single-character wildcard and a schema called `pgbouncer` disappears too.
 *
 * Held here as a value and interpolated by the queries that need it, rather than
 * written into each of them. Written inline it has to survive whatever quoting
 * the surrounding statement uses, and it did not: in a template literal a lone
 * backslash before an underscore is dropped, which turns the escape back into
 * the wildcard silently.
 *
 * The prefix is the rule rather than a list of names because the list cannot be
 * complete - `pg_temp_N` and `pg_toast_temp_N` are created per backend as
 * sessions make temporary tables, so the set changes while somebody is looking
 * at it. Naming three fixed schemas and one of the two patterns is what shipped,
 * and `pg_toast_temp_3` duly turned up in the schema selector. Safe to exclude
 * wholesale: Postgres reserves the prefix and refuses to create a schema with
 * it, so there is no user schema this can hide.
 */
export const POSTGRES_SYSTEM_SCHEMA_LIKE = "pg\\_%";

/**
 * The schemas an engine hands back that nobody keeps their own tables in.
 *
 * Postgres returns `information_schema` and its `pg_*` catalogs alongside the
 * one somebody actually uses, and they sort first. MySQL does the same with its
 * own bookkeeping databases.
 */
const SYSTEM_NAMESPACES = new Set([
    "information_schema",
    "pg_catalog",
    "pg_toast",
    "sys",
    "mysql",
    "performance_schema"
]);

/**
 * Which schema to open a database on.
 *
 * `public` where there is one, which is where a Postgres database keeps its
 * tables unless somebody has deliberately arranged otherwise. Otherwise the first
 * one that is not the engine's own bookkeeping, and only then whatever came
 * first.
 *
 * **It lives here, once, and the server is the only caller.** It was briefly in
 * the browser as well, which is the bug it now exists to prevent: the screen
 * labeled the selector `public` while the server had read its relations from
 * whichever schema sorted first, so the box named one schema and listed another -
 * and opening a table from that list asked for it under the name in the box.
 * Where a table of that name existed in both, that is rows from the wrong schema
 * with nothing on screen saying so.
 *
 * Pure, so it can be reasoned about without a database.
 */
export function openingNamespace(namespaces: readonly DataNamespace[]): string | null {
    const named = namespaces.map((entry) => entry.name);
    if (named.includes("public")) return "public";
    return named.find((name) => !SYSTEM_NAMESPACES.has(name)) ?? named[0] ?? null;
}

/** How many rows a page holds unless somebody says otherwise. A screenful of a
 *  wide table, and small enough that a mistyped filter is not a download. */
export const PAGE_ROWS = 100;

/** The hard ceiling on one page, whatever is asked for. */
export const MAX_ROWS = 1000;

/** The most rows one typed statement brings back. The rest are read past and
 *  dropped, so a `SELECT *` over a large table costs the statement's time limit
 *  rather than this server's memory. */
export const MAX_STATEMENT_ROWS = 1000;

/** How long one statement may run before the engine is told to stop it. */
export const STATEMENT_TIMEOUT_MS = 30_000;

/** Said under a result that was cut short. Matched to the catalog by `words`. */
export const TRUNCATED_NOTE = `Showing the first ${MAX_STATEMENT_ROWS} rows.`;

/** Refused because the connection is read-only. Its own class so a screen can
 *  say the one useful thing about it rather than printing an engine's error. */
export class ReadOnlyError extends Error {
    constructor(what: string) {
        super(
            `This connection is read-only, and ${what} would change the database. Turn read-only off on the connection if you meant to.`
        );
        this.name = "ReadOnlyError";
    }
}

/** Refused before it was sent: a name that cannot be an identifier, a limit
 *  outside what the browser will ask for. */
export class DataRequestError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "DataRequestError";
    }
}

/** Said when a database asked for is not one the server listed for this
 *  account. Matched to the catalog by `words`. */
export const NO_SUCH_DATABASE = "There is no database by that name on this server.";

/** The page size to actually use for a request that asked for one. */
export function pageSize(asked: number | undefined): number {
    if (!asked || !Number.isFinite(asked)) return PAGE_ROWS;
    return Math.min(MAX_ROWS, Math.max(1, Math.floor(asked)));
}
