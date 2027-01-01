/**
 * Flaky tests: one that both failed and passed on the same commit, in different
 * attempts. Within one attempt the same name can run on several machines, so a
 * pass and a failure there are one failed attempt, not a flake.
 */

import type { Query } from "./insight";
import { Prisma, prisma } from "@polaris/db";

export interface Flaky {
    suite: string;
    name: string;
    /** On how many commits it did both. */
    commits: number;
    lastAt: string;
}

const database: Query = (sql) => prisma.$queryRaw(sql);

export async function readFlaky(repoKey: string, query: Query = database): Promise<Flaky[]> {
    const rows = await query(Prisma.sql`
        WITH tries AS (
            SELECT "suite", "name", "sha", "runId", "attempt",
                MAX(CASE WHEN "outcome" = 'failed' THEN 1 ELSE 0 END) AS "failed",
                MAX(CASE WHEN "outcome" = 'passed' THEN 1 ELSE 0 END) AS "passed",
                MAX("ranAt") AS "at"
            FROM "RunnerTestCase"
            WHERE "repoKey" = ${repoKey}
            GROUP BY "suite", "name", "sha", "runId", "attempt"
        ), commits AS (
            SELECT "suite", "name", "sha", MAX("at") AS "at"
            FROM tries
            GROUP BY "suite", "name", "sha"
            HAVING SUM("failed") > 0 AND SUM(CASE WHEN "failed" = 0 AND "passed" = 1 THEN 1 ELSE 0 END) > 0
        )
        SELECT "suite", "name", COUNT(*) AS "commits", MAX("at") AS "lastAt"
        FROM commits
        GROUP BY "suite", "name"
        ORDER BY COUNT(*) DESC, MAX("at") DESC
        LIMIT 100`);
    return rows.map((row) => ({
        suite: String(row.suite),
        name: String(row.name),
        commits: Number(row.commits),
        lastAt: new Date(row.lastAt as string | Date).toISOString()
    }));
}
