/** What counts as a flaky test, asked of a real SQL engine. */

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { readFlaky } from "@/lib/runners/flaky";
import type { Query } from "@/lib/runners/insight";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

const db = new DatabaseSync(":memory:");
db.exec(`CREATE TABLE "RunnerTestCase" ("repoKey" TEXT, "suite" TEXT, "name" TEXT, "sha" TEXT,
    "runId" INTEGER, "attempt" INTEGER, "outcome" TEXT, "ranAt" TEXT)`);
const insert = db.prepare(`INSERT INTO "RunnerTestCase" VALUES (?, 's', ?, ?, ?, ?, ?, ?)`);
const add = (name: string, sha: string, runId: number, attempt: number, outcome: string, repo = "octo/app") =>
    insert.run(repo, name, sha, runId, attempt, outcome, `2026-03-0${attempt}T10:00:00.000Z`);

// Failed, then passed on a re-run of the same commit.
add("flaky", "a", 1, 1, "failed");
add("flaky", "a", 1, 2, "passed");
// Fixed by a new commit.
add("fixed", "a", 1, 1, "failed");
add("fixed", "b", 2, 1, "passed");
// Passes on one machine and fails on another, every time.
add("matrix", "a", 1, 1, "failed");
add("matrix", "a", 1, 1, "passed");
// Always failing.
add("broken", "a", 1, 1, "failed");
add("broken", "a", 1, 2, "failed");
add("elsewhere", "a", 1, 1, "failed", "other/repo");
add("elsewhere", "a", 1, 2, "passed", "other/repo");

const query: Query = async (sql) => db.prepare(sql.sql).all(...(sql.values as string[]));

describe("flaky tests", () => {
    it("are those that failed and passed on one commit across attempts", async () => {
        expect(await readFlaky("octo/app", query)).toEqual([
            { suite: "s", name: "flaky", commits: 1, lastAt: "2026-03-02T10:00:00.000Z" }
        ]);
    });
});
