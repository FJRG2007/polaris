/**
 * What the analytics readers do with a PostgreSQL's answers, against a scripted
 * stand-in for the database: which statements they send, and what each state of
 * statement statistics comes out as. Nothing here is run against a real server.
 */

import { describe, expect, it, vi } from "vitest";
import * as pg from "@/lib/data/analytics/postgres";
import type { QueryResult } from "@/lib/data/driver";
import { readTables } from "@/lib/data/analytics/tables";
import { readThisTick } from "@/lib/data/analytics/sampler";
import { readStatements } from "@/lib/data/analytics/statements";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/data/connections", () => ({ addressOf: vi.fn(), managedAddress: vi.fn() }));

function result(columns: string[], rows: unknown[][]): QueryResult {
    return { statement: "", columns, rows, affected: null, ms: 1 };
}

/** A database that answers each statement by the first matching fragment. */
function scripted(script: [RegExp, QueryResult | Error][]) {
    const sent: string[] = [];
    const query: pg.Query = async (statement) => {
        sent.push(statement);
        for (const [pattern, answer] of script) {
            if (pattern.test(statement)) {
                if (answer instanceof Error) throw answer;
                return [answer];
            }
        }
        throw new Error(`unscripted: ${statement.slice(0, 60)}`);
    };
    return { query, sent };
}

const PROBE = ["available", "installed", "has_view", "loaded", "version"];
const probe = (available: boolean, installed: boolean, loaded: boolean, version = 160000) =>
    result(PROBE, [[available, installed, installed, loaded, version]]);

const STAT_COLUMNS = [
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
    "deadlocks",
    "numbackends",
    "size",
    "active",
    "has_view",
    "loaded",
    "version"
];
const statRow = (hasView: boolean, loaded: boolean, version = 160000) =>
    result(STAT_COLUMNS, [["10", "1", "5", "95", "100", "50", "7", "3", "2", "0", "0", "0", "4", "123456", "1", hasView, loaded, version]]);

describe("readSample", () => {
    it("reads the counters and gauges from one statement when there are no statement statistics", async () => {
        const { query, sent } = scripted([[/pg_stat_database/, statRow(false, false)]]);
        const reading = await pg.readSample(query);
        expect(sent).toHaveLength(1);
        expect(reading.c).toMatchObject({ xact_commit: 10, blks_hit: 95, tup_inserted: 7 });
        expect(reading.g).toEqual({ clients: 4, active: 1, size: 123456 });
        expect(reading.c.read_calls).toBeUndefined();
    });

    it("adds the read and write totals when the statements view is loaded", async () => {
        const { query, sent } = scripted([
            [/pg_stat_database/, statRow(true, true)],
            [
                /GROUP BY kind/,
                result(["kind", "calls", "ms"], [["read", "100", "250.5"], ["write", "10", "80"], ["other", "3", "1"]])
            ]
        ]);
        const reading = await pg.readSample(query);
        expect(sent).toHaveLength(2);
        expect(sent[1]).toContain("total_exec_time");
        expect(reading.c).toMatchObject({ read_calls: 100, read_ms: 250.5, write_calls: 10, write_ms: 80 });
    });

    it("asks for the older column names before PostgreSQL 13", async () => {
        const { query, sent } = scripted([
            [/pg_stat_database/, statRow(true, true, 120000)],
            [/GROUP BY kind/, result(["kind", "calls", "ms"], [])]
        ]);
        await pg.readSample(query);
        expect(sent[1]).toContain("total_time");
        expect(sent[1]).not.toContain("total_exec_time");
    });

    it("still returns the counters when the statements view cannot be read", async () => {
        const { query } = scripted([
            [/pg_stat_database/, statRow(true, true)],
            [/GROUP BY kind/, new Error("permission denied for view pg_stat_statements")]
        ]);
        const reading = await pg.readSample(query);
        expect(reading.c.xact_commit).toBe(10);
        expect(reading.c.read_calls).toBeUndefined();
    });

    it("sends only reads", async () => {
        const { query, sent } = scripted([
            [/pg_stat_database/, statRow(true, true)],
            [/GROUP BY kind/, result(["kind", "calls", "ms"], [])]
        ]);
        await pg.readSample(query);
        for (const statement of sent) expect(statement.trim()).toMatch(/^SELECT/i);
    });
});

describe("readStatements states", () => {
    const quiet = { managed: false, readOnly: false };

    it("says missing when the module is not shipped", async () => {
        const { query } = scripted([[/pg_available_extensions/, probe(false, false, false)]]);
        expect(await readStatements(query, quiet)).toMatchObject({ state: "missing", canEnable: false });
    });

    it("offers a restart on a database Polaris runs when the library is not loaded", async () => {
        const { query } = scripted([[/pg_available_extensions/, probe(true, false, false)]]);
        expect(await readStatements(query, { managed: true, readOnly: false })).toMatchObject({
            state: "restart",
            canEnable: true
        });
    });

    it("names the setting, without a button, when the library is not loaded on someone else's server", async () => {
        const { query } = scripted([[/pg_available_extensions/, probe(true, false, false)]]);
        expect(await readStatements(query, quiet)).toMatchObject({ state: "preload", canEnable: false });
    });

    it("offers to create the extension when the library is loaded and it is not created", async () => {
        const { query } = scripted([[/pg_available_extensions/, probe(true, false, true)]]);
        expect(await readStatements(query, quiet)).toMatchObject({ state: "install", canEnable: true });
    });

    it("does not offer to create it on a read-only connection", async () => {
        const { query } = scripted([[/pg_available_extensions/, probe(true, false, true)]]);
        expect(await readStatements(query, { managed: false, readOnly: true })).toMatchObject({
            state: "readOnly",
            canEnable: false
        });
    });

    it("says denied when every statement is hidden from this account", async () => {
        const { query } = scripted([
            [/pg_available_extensions/, probe(true, true, true)],
            [/OVER \(\)/, result(["query", "calls"], [["<insufficient privilege>", 4]])],
            [/GROUP BY kind/, result(["kind", "calls", "ms"], [])]
        ]);
        expect(await readStatements(query, quiet)).toMatchObject({ state: "denied" });
    });

    it("lists statements with their kind, share and an estimated slow end", async () => {
        const columns = ["query", "calls", "rows", "total", "mean", "stddev", "max", "shared_blks_hit", "shared_blks_read", "grand"];
        const { query } = scripted([
            [/pg_available_extensions/, probe(true, true, true)],
            [
                /OVER \(\)/,
                result(columns, [
                    ["SELECT * FROM users WHERE id = $1", "1000", "1000", "750", "0.75", "0.5", "40", "900", "100", "1000"],
                    ["UPDATE users SET a = $1", "10", "10", "250", "25", "5", "60", "0", "0", "1000"]
                ])
            ],
            [/GROUP BY kind/, result(["kind", "calls", "ms"], [["read", "1000", "750"], ["write", "10", "250"]])]
        ]);
        const report = await readStatements(query, quiet);
        expect(report.state).toBe("ready");
        expect(report.statements[0]).toMatchObject({ kind: "read", share: 75, cacheHit: 90 });
        expect(report.statements[0]!.p95Ms).toBeCloseTo(0.75 + 1.645 * 0.5);
        expect(report.statements[1]).toMatchObject({ kind: "write", share: 25, cacheHit: null });
        expect(report.kinds.read.meanMs).toBeCloseTo(0.75);
        expect(report.kinds.write.meanMs).toBeCloseTo(25);
        expect(report.kinds.other.meanMs).toBeNull();
    });
});

describe("readTables", () => {
    it("builds rows with the parts of the size, the hit rate and the weight flag", async () => {
        const tables = result(
            ["schema", "name", "total", "heap", "idx", "toast", "est", "n_live_tup", "n_dead_tup", "seq_scan", "idx_scan", "seq_tup_read", "idx_tup_fetch", "n_tup_ins", "n_tup_upd", "n_tup_del", "n_tup_hot_upd", "last_vacuum", "last_autovacuum", "last_analyze", "last_autoanalyze", "heap_blks_read", "heap_blks_hit", "idx_blks_read", "idx_blks_hit"],
            [["public", "events", "104857600", "10485760", "94371840", "0", "5000", "5000", "100", "4", "12", "20000", "300", "50", "5", "1", "2", null, new Date("2026-12-18T10:00:00Z"), null, null, "10", "90", "0", "0"]]
        );
        const { query } = scripted([
            [/FROM pg_class c/, tables],
            [/pg_stat_user_indexes/, result(["schema", "tbl", "name", "bytes", "idx_scan", "idx_tup_read", "indisunique", "indisprimary"], [["public", "events", "events_pkey", "1000", "5", "5", true, true], ["public", "events", "events_old_idx", "2000", "0", "0", false, false]])],
            [/pg_database_size/, result(["size"], [["200000000"]])]
        ]);
        const report = await readTables(query);
        expect(report.databaseBytes).toBe(200000000);
        expect(report.tables[0]).toMatchObject({
            name: "events",
            totalBytes: 104857600,
            indexBytes: 94371840,
            idxShare: 75,
            heapHit: 90,
            idxHit: null,
            attention: "high",
            lastAutovacuum: "2026-12-18T10:00:00.000Z",
            lastVacuum: null
        });
        expect(report.truncated).toBe(false);
        expect(report.indexes.map((index) => index.unused)).toEqual([false, true]);
    });

    it("says when more tables exist than are listed", async () => {
        const many = result(["schema", "name", "total"], Array.from({ length: pg.TABLE_LIMIT + 1 }, (_, i) => ["public", `t${i}`, "1"]));
        const { query, sent } = scripted([
            [/FROM pg_class c/, many],
            [/pg_stat_user_indexes/, result([], [])],
            [/pg_database_size/, result(["size"], [["1"]])]
        ]);
        const report = await readTables(query);
        expect(report.tables).toHaveLength(pg.TABLE_LIMIT);
        expect(report.truncated).toBe(true);
        expect(sent[0]).toContain(`LIMIT ${pg.TABLE_LIMIT + 1}`);
        expect(sent[0]).toContain("NOT LIKE 'pg\\_%'");
    });
});

describe("readThisTick", () => {
    const now = Date.UTC(2026, 11, 19, 12, 0, 0);
    it("reads a healthy database every tick", () => {
        expect(readThisTick({ failures: 0, lastSampledAt: new Date(now - 60_000) }, now)).toBe(true);
        expect(readThisTick({ failures: 4, lastSampledAt: null }, now)).toBe(true);
    });

    it("backs off a database that keeps failing, then retries", () => {
        expect(readThisTick({ failures: 6, lastSampledAt: new Date(now - 60_000) }, now)).toBe(false);
        expect(readThisTick({ failures: 6, lastSampledAt: new Date(now - 20 * 60_000) }, now)).toBe(true);
    });

    it("gives up until somebody opens the screen again", () => {
        expect(readThisTick({ failures: 500, lastSampledAt: new Date(now - 3_600_000) }, now)).toBe(false);
    });
});
