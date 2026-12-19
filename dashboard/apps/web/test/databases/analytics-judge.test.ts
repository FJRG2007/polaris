/**
 * The judgments the Activity screens make: heavy tables, unused indexes, and
 * whether a statement reads or writes.
 */

import { describe, expect, it } from "vitest";
import * as judge from "@/lib/data/analytics/judge";

const MIB = 1024 * 1024;

describe("tableWeight", () => {
    it("is quiet for a small, tidy table", () => {
        const weight = judge.tableWeight({ heapBytes: 10 * MIB, indexBytes: 2 * MIB, live: 5000, dead: 10 });
        expect(weight.level).toBe("none");
        expect(weight.reasons).toEqual([]);
    });

    it("ignores a ratio that means nothing on tiny indexes", () => {
        const weight = judge.tableWeight({ heapBytes: 8 * 1024, indexBytes: 64 * 1024, live: 10, dead: 0 });
        expect(weight.level).toBe("none");
    });

    it("watches indexes that outgrew the table, and flags them past three times", () => {
        expect(judge.tableWeight({ heapBytes: 10 * MIB, indexBytes: 15 * MIB, live: 1, dead: 0 }).level).toBe("watch");
        const heavy = judge.tableWeight({ heapBytes: 10 * MIB, indexBytes: 40 * MIB, live: 1, dead: 0 });
        expect(heavy.level).toBe("high");
        expect(heavy.reasons).toEqual(["indexes"]);
    });

    it("flags a backlog of dead rows, but not a handful", () => {
        expect(judge.tableWeight({ heapBytes: MIB, indexBytes: 0, live: 10, dead: 30 }).level).toBe("none");
        expect(judge.tableWeight({ heapBytes: MIB, indexBytes: 0, live: 6000, dead: 2000 }).level).toBe("watch");
        const urgent = judge.tableWeight({ heapBytes: MIB, indexBytes: 0, live: 1000, dead: 5000 });
        expect(urgent.level).toBe("high");
        expect(urgent.reasons).toEqual(["dead"]);
    });

    it("reports both reasons and the louder level", () => {
        const weight = judge.tableWeight({ heapBytes: 10 * MIB, indexBytes: 15 * MIB, live: 1000, dead: 5000 });
        expect(weight.level).toBe("high");
        expect(weight.reasons).toEqual(["indexes", "dead"]);
    });

    it("has no ratio for a table with no heap or no counts", () => {
        const weight = judge.tableWeight({ heapBytes: 0, indexBytes: 0, live: null, dead: null });
        expect(weight.indexRatio).toBeNull();
        expect(weight.deadRatio).toBeNull();
    });
});

describe("indexUnused", () => {
    it("flags only an index nothing has scanned that enforces nothing", () => {
        expect(judge.indexUnused({ scans: 0, unique: false, primary: false })).toBe(true);
        expect(judge.indexUnused({ scans: 0, unique: true, primary: false })).toBe(false);
        expect(judge.indexUnused({ scans: 0, unique: false, primary: true })).toBe(false);
        expect(judge.indexUnused({ scans: 3, unique: false, primary: false })).toBe(false);
    });
});

describe("percentages", () => {
    it("hit percent is null when nothing was read", () => {
        expect(judge.hitPercent(0, 0)).toBeNull();
        expect(judge.hitPercent(null, 5)).toBeNull();
        expect(judge.hitPercent(90, 10)).toBe(90);
    });

    it("index share is null for a table never scanned", () => {
        expect(judge.indexScanShare(0, 0)).toBeNull();
        expect(judge.indexScanShare(1, 3)).toBe(75);
    });
});

describe("statementKind", () => {
    it.each([
        ["SELECT * FROM users WHERE id = $1", "read"],
        ["  select 1", "read"],
        ["WITH recent AS (SELECT 1) SELECT * FROM recent", "read"],
        ["SHOW server_version", "read"],
        ["INSERT INTO users (name) VALUES ($1)", "write"],
        ["UPDATE users SET name = $1 WHERE id = $2", "write"],
        ["delete from users where id = $1", "write"],
        ["WITH moved AS (DELETE FROM a RETURNING *) INSERT INTO b SELECT * FROM moved", "write"],
        ["WITH x AS (UPDATE t SET a = 1 RETURNING *) SELECT * FROM x", "write"],
        ["COPY users FROM STDIN", "write"],
        ["CREATE INDEX i ON t (a)", "other"],
        ["VACUUM users", "other"],
        ["BEGIN", "other"]
    ])("%s is a %s", (text, kind) => {
        expect(judge.statementKind(text)).toBe(kind);
    });
});

describe("estimateP95", () => {
    it("adds 1.645 deviations to the mean", () => {
        expect(judge.estimateP95(10, 2, 1000)).toBeCloseTo(13.29);
    });

    it("never claims slower than the slowest call seen", () => {
        expect(judge.estimateP95(10, 50, 40)).toBe(40);
    });
});
