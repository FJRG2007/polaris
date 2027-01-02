/**
 * A repository's figures over a period, added up by the database.
 *
 * Plain SQL with window functions: the median and the 95th percentile are the
 * nearest-rank value, which every database Polaris runs on can work out. Runs
 * and jobs that were skipped took no machine and no time, so they are left out.
 */

import { Prisma, prisma } from "@polaris/db";

export type Query = (sql: Prisma.Sql) => Promise<Array<Record<string, unknown>>>;

const database: Query = (sql) => prisma.$queryRaw(sql);

export interface Figures {
    workflow: string;
    /** Empty for a workflow's own figures. */
    job: string;
    total: number;
    success: number;
    failure: number;
    p50: number;
    p95: number;
    waitP50: number;
    waitP95: number;
}

export interface DayFigures {
    day: string;
    total: number;
    success: number;
    failure: number;
}

export interface Insight {
    runs: Figures;
    jobs: Figures;
    ownMs: number;
    githubMs: number;
    days: DayFigures[];
    workflows: Figures[];
    jobList: Figures[];
}

const MAX_GROUPS = 200;

function figures(row: Record<string, unknown> | undefined): Figures {
    const number = (name: string) => Number(row?.[name] ?? 0);
    return {
        workflow: String(row?.workflow ?? ""),
        job: String(row?.job ?? ""),
        total: number("total"),
        success: number("success"),
        failure: number("failure"),
        p50: number("p50"),
        p95: number("p95"),
        waitP50: number("waitP50"),
        waitP95: number("waitP95")
    };
}

/** The figures of each group of `table`, the busiest first. */
function grouped(
    table: Prisma.Sql,
    columns: { workflow: Prisma.Sql; job: Prisma.Sql; wait: Prisma.Sql },
    repoKey: string,
    since: Date
): Prisma.Sql {
    return Prisma.sql`
        WITH base AS (
            SELECT ${columns.workflow} AS "workflow", ${columns.job} AS "job", "conclusion", "durationMs",
                ${columns.wait} AS "waitMs"
            FROM ${table}
            WHERE "repoKey" = ${repoKey} AND "startedAt" >= ${since} AND "conclusion" <> 'skipped'
        ), ranked AS (
            SELECT base.*,
                ROW_NUMBER() OVER (PARTITION BY "workflow", "job" ORDER BY "durationMs") AS "byDuration",
                ROW_NUMBER() OVER (PARTITION BY "workflow", "job" ORDER BY "waitMs") AS "byWait",
                COUNT(*) OVER (PARTITION BY "workflow", "job") AS "size"
            FROM base
        )
        SELECT "workflow", "job", COUNT(*) AS "total",
            SUM(CASE WHEN "conclusion" = 'success' THEN 1 ELSE 0 END) AS "success",
            SUM(CASE WHEN "conclusion" = 'failure' THEN 1 ELSE 0 END) AS "failure",
            MIN(CASE WHEN "byDuration" * 100 >= "size" * 50 THEN "durationMs" END) AS "p50",
            MIN(CASE WHEN "byDuration" * 100 >= "size" * 95 THEN "durationMs" END) AS "p95",
            MIN(CASE WHEN "byWait" * 100 >= "size" * 50 THEN "waitMs" END) AS "waitP50",
            MIN(CASE WHEN "byWait" * 100 >= "size" * 95 THEN "waitMs" END) AS "waitP95"
        FROM ranked
        GROUP BY "workflow", "job"
        ORDER BY COUNT(*) DESC, "workflow", "job"
        LIMIT ${MAX_GROUPS}`;
}

const RUNS = Prisma.sql`"RunnerHistoryRun"`;
const JOBS = Prisma.sql`"RunnerHistoryJob"`;
const NONE = Prisma.sql`''`;
const NO_WAIT = Prisma.sql`0`;
const WORKFLOW = Prisma.sql`"workflow"`;
const NAME = Prisma.sql`"name"`;
const WAIT = Prisma.sql`"waitMs"`;

export async function readFigures(repoKey: string, since: Date, query: Query = database): Promise<Insight> {
    const [runs, jobs, workflows, jobList, minutes, days] = await Promise.all([
        query(grouped(RUNS, { workflow: NONE, job: NONE, wait: NO_WAIT }, repoKey, since)),
        query(grouped(JOBS, { workflow: NONE, job: NONE, wait: WAIT }, repoKey, since)),
        query(grouped(RUNS, { workflow: WORKFLOW, job: NONE, wait: NO_WAIT }, repoKey, since)),
        query(grouped(JOBS, { workflow: WORKFLOW, job: NAME, wait: WAIT }, repoKey, since)),
        query(Prisma.sql`
            SELECT "own", SUM("durationMs") AS "spent" FROM "RunnerHistoryJob"
            WHERE "repoKey" = ${repoKey} AND "startedAt" >= ${since}
            GROUP BY "own"`),
        query(Prisma.sql`
            SELECT "day", COUNT(*) AS "total",
                SUM(CASE WHEN "conclusion" = 'success' THEN 1 ELSE 0 END) AS "success",
                SUM(CASE WHEN "conclusion" = 'failure' THEN 1 ELSE 0 END) AS "failure"
            FROM "RunnerHistoryRun"
            WHERE "repoKey" = ${repoKey} AND "startedAt" >= ${since} AND "conclusion" <> 'skipped'
            GROUP BY "day" ORDER BY "day"`)
    ]);
    const spent = (own: boolean) => Number(minutes.find((row) => Boolean(row.own) === own)?.spent ?? 0);
    return {
        runs: figures(runs[0]),
        jobs: figures(jobs[0]),
        ownMs: spent(true),
        githubMs: spent(false),
        days: days.map((row) => ({
            day: String(row.day),
            total: Number(row.total),
            success: Number(row.success),
            failure: Number(row.failure)
        })),
        workflows: workflows.map(figures),
        jobList: jobList.map(figures)
    };
}
