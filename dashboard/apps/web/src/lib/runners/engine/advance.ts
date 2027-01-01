/**
 * Moving a run on: a job whose needs are over gets its rows (one per matrix
 * combination, or one that says it was skipped), cancellation and `fail-fast`
 * reach the ones still waiting, and a run with nothing left ends.
 */

import { prisma } from "@polaris/db";
import type { Value } from "./expressions";
import { readWorkflow, type Job, type Workflow } from "./workflow";
import {
    concurrency,
    expansion,
    filled,
    githubContext,
    jobName,
    jobResult,
    jobRuns,
    neededBy,
    type RunContext
} from "./plan";

type Run = Awaited<ReturnType<typeof activeRuns>>[number];
type Row = Run["jobs"][number];

export const activeRuns = () =>
    prisma.runnerEngineRun.findMany({
        where: { state: { in: ["queued", "running"] } },
        include: {
            // Without the logs: this is read on every pass.
            jobs: {
                select: {
                    id: true,
                    jobId: true,
                    index: true,
                    state: true,
                    result: true,
                    allowFailure: true,
                    outputs: true,
                    matrix: true,
                    cancelRequestedAt: true,
                    concurrencyGroup: true
                }
            }
        },
        orderBy: { createdAt: "asc" }
    });

/** The values a job's own keys are read with, before it has a matrix. */
export function jobValues(run: Run, workflow: Workflow, job: Job, rows: readonly Row[]) {
    const context = run.context as unknown as RunContext;
    const { needs, above, ready } = neededBy(workflow, job, rows);
    const values: Record<string, Value> = {
        github: githubContext(run, workflow.name ?? run.workflow, context, job.id),
        needs: needs as unknown as Value,
        vars: (context.facts.vars ?? {}) as Record<string, string>,
        inputs: {}
    };
    return { values, above, ready, needs };
}

const closed = (result: "skipped" | "cancelled" | "failure", reason?: string) => ({
    state: "done",
    result,
    reason,
    finishedAt: new Date()
});

/** The rows a job starts as, once what it needs is over. */
function rowsFor(run: Run, workflow: Workflow, job: Job) {
    const { values, above, ready } = jobValues(run, workflow, job, run.jobs);
    if (!ready) return null;
    const one = { runId: run.id, jobId: job.id, index: 0, name: job.name ?? job.id };
    const cancelled = run.cancelRequestedAt !== null;
    try {
        if (!jobRuns(job, values, above, cancelled)) return [{ ...one, ...closed(cancelled ? "cancelled" : "skipped") }];
        const { combinations, failFast, maxParallel } = expansion(job, values);
        return combinations.map((combination, index) => {
            const own: Record<string, Value> = {
                ...values,
                matrix: combination ?? {},
                strategy: {
                    "fail-fast": failFast,
                    "job-index": index,
                    "job-total": combinations.length,
                    "max-parallel": Math.min(maxParallel, combinations.length)
                }
            };
            const group = concurrency(job.concurrency, own);
            const limit = Number(filled(job["timeout-minutes"] ?? 360, own));
            const carryOn = job["continue-on-error"];
            return {
                ...one,
                index,
                name: jobName(job, own, combination),
                matrix: combination ?? undefined,
                concurrencyGroup: group?.group ?? null,
                allowFailure: carryOn !== undefined && String(filled(carryOn, own)) === "true",
                timeoutMinutes: limit > 0 ? Math.min(Math.ceil(limit), 360) : 360
            };
        });
    } catch (error) {
        return [{ ...one, ...closed("failure", error instanceof Error ? error.message : "The job cannot be read") }];
    }
}

/** At most one job of a group runs and one waits: a newer one takes the waiting
 *  place, and ends the running one when it says so. */
async function takeJobGroup(run: Run, workflow: Workflow, job: Job): Promise<void> {
    if (job.concurrency === undefined) return;
    const mine = await prisma.runnerEngineJob.findMany({
        where: { runId: run.id, jobId: job.id, state: "queued" },
        select: { concurrencyGroup: true, matrix: true }
    });
    for (const row of mine) {
        if (!row.concurrencyGroup) continue;
        const others = {
            concurrencyGroup: row.concurrencyGroup,
            run: { repoKey: run.repoKey },
            NOT: { runId: run.id, jobId: job.id }
        };
        await prisma.runnerEngineJob.updateMany({
            where: { ...others, state: "queued" },
            data: closed("cancelled")
        });
        const { values } = jobValues(run, workflow, job, run.jobs);
        const own = { ...values, matrix: (row.matrix ?? {}) as Value };
        if (concurrency(job.concurrency, own)?.cancelInProgress) {
            await prisma.runnerEngineJob.updateMany({
                where: { ...others, state: { in: ["starting", "running"] } },
                data: { cancelRequestedAt: new Date() }
            });
        }
    }
}

const queued = (rows: readonly Row[], jobId: string) =>
    rows.filter((row) => row.jobId === jobId && row.state === "queued");

async function end(run: Run, result: string, reason?: string): Promise<void> {
    await prisma.runnerEngineRun.updateMany({
        where: { id: run.id, state: "running" },
        data: { state: "done", result, reason, finishedAt: new Date() }
    });
}

async function reload(run: Run): Promise<void> {
    run.jobs = await prisma.runnerEngineJob.findMany({ where: { runId: run.id } });
}

export async function advanceRun(run: Run): Promise<void> {
    const read = readWorkflow(run.source);
    if ("refusals" in read) return end(run, "refused", "The workflow can no longer be read");
    const { workflow } = read;

    // In the order `needs` allows, so one pass skips a whole chain.
    for (const job of workflow.jobs) {
        const rows = run.jobs.filter((row) => row.jobId === job.id);
        if (rows.length === 0) {
            const made = rowsFor(run, workflow, job);
            if (!made) continue;
            await prisma.runnerEngineJob.createMany({ data: made, skipDuplicates: true });
            await takeJobGroup(run, workflow, job);
            await reload(run);
            continue;
        }

        const waiting = queued(run.jobs, job.id);
        if (waiting.length === 0) continue;
        const { values, above } = jobValues(run, workflow, job, run.jobs);
        const failedLeg = rows.some((row) => row.result === "failure" && !row.allowFailure);
        const stopped =
            run.cancelRequestedAt !== null && !jobRuns(job, values, above, true)
                ? true
                : failedLeg && expansion(job, values).failFast;
        if (!stopped) continue;
        await prisma.runnerEngineJob.updateMany({
            where: { id: { in: waiting.map((row) => row.id) }, state: "queued" },
            data: closed("cancelled")
        });
        if (failedLeg) {
            await prisma.runnerEngineJob.updateMany({
                where: { runId: run.id, jobId: job.id, state: { in: ["starting", "running"] } },
                data: { cancelRequestedAt: new Date() }
            });
        }
        await reload(run);
    }

    const results = workflow.jobs.map((job) => jobResult(run.jobs.filter((row) => row.jobId === job.id)));
    if (results.some((result) => result === null)) return;
    const names = results.map((result) => result!.result);
    await end(
        run,
        names.includes("failure")
            ? "failure"
            : run.cancelRequestedAt || names.includes("cancelled")
              ? "cancelled"
              : "success"
    );
}
