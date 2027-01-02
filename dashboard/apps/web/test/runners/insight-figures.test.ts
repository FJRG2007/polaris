/** The aggregates, run against a real SQL engine rather than described. */

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { readFigures, type Query } from "@/lib/runners/insight";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

const db = new DatabaseSync(":memory:");
db.exec(`
    CREATE TABLE "RunnerHistoryRun" ("repoKey" TEXT, "workflow" TEXT, "conclusion" TEXT,
        "durationMs" INTEGER, "startedAt" TEXT, "day" TEXT);
    CREATE TABLE "RunnerHistoryJob" ("repoKey" TEXT, "workflow" TEXT, "name" TEXT, "conclusion" TEXT,
        "durationMs" INTEGER, "waitMs" INTEGER, "own" INTEGER, "startedAt" TEXT);
`);
const run = db.prepare(`INSERT INTO "RunnerHistoryRun" VALUES (?, ?, ?, ?, ?, ?)`);
const job = db.prepare(`INSERT INTO "RunnerHistoryJob" VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
const at = "2026-03-02T10:00:00.000Z";
for (let index = 1; index <= 20; index += 1) {
    run.run("octo/app", "CI", index <= 5 ? "failure" : "success", index * 1000, at, "2026-03-02");
}
run.run("octo/app", "CI", "skipped", 0, at, "2026-03-02");
run.run("octo/app", "CI", "success", 999_000, "2025-01-01T00:00:00.000Z", "2025-01-01");
run.run("other/repo", "CI", "failure", 999_000, at, "2026-03-02");
job.run("octo/app", "CI", "build", "success", 60_000, 5_000, 1, at);
job.run("octo/app", "CI", "build", "failure", 120_000, 15_000, 0, at);

const query: Query = async (sql) =>
    db
        .prepare(sql.sql)
        .all(...sql.values.map((value) => (value instanceof Date ? value.toISOString() : (value as string | number))));

describe("the figures of a repository", () => {
    it("adds up one repository's period and nothing else", async () => {
        const figures = await readFigures("octo/app", new Date("2026-03-01T00:00:00Z"), query);
        expect(figures.runs).toMatchObject({ total: 20, success: 15, failure: 5, p50: 10_000, p95: 19_000 });
        expect(figures.days).toEqual([{ day: "2026-03-02", total: 20, success: 15, failure: 5 }]);
        expect(figures.workflows).toHaveLength(1);
        expect(figures.jobList[0]).toMatchObject({ job: "build", total: 2, waitP50: 5_000, waitP95: 15_000 });
        expect([figures.ownMs, figures.githubMs]).toEqual([60_000, 120_000]);
    });

    it("answers zeros for a repository with nothing kept", async () => {
        const figures = await readFigures("octo/empty", new Date(0), query);
        expect(figures.runs.total).toBe(0);
        expect(figures.workflows).toEqual([]);
    });
});
