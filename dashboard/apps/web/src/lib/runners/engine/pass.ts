/**
 * One pass of the engine: plan what happened, read back what ended, move runs on
 * and start what is waiting. Nothing it decides lives in memory, so a restarted
 * dashboard carries on.
 */

import { prisma } from "@polaris/db";
import { planEvents } from "./plan-events";
import { pruneActions } from "./action-store";
import { startJobs, watchJobs } from "./execute";
import { activeRuns, advanceRun } from "./advance";

const KEEP_RUNS_MS = 30 * 24 * 60 * 60 * 1000;
const PRUNE_EVERY_MS = 60 * 60 * 1000;

let prunedAt = 0;

/** A waiting run takes its concurrency group once nothing else holds it. */
async function admit(run: { id: string; repoKey: string; concurrencyGroup: string | null }): Promise<boolean> {
    return prisma.$transaction(async (db) => {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('polaris-runner-engine'))`;
        if (run.concurrencyGroup) {
            const busy = await db.runnerEngineRun.count({
                where: { repoKey: run.repoKey, concurrencyGroup: run.concurrencyGroup, state: "running" }
            });
            if (busy > 0) return false;
        }
        const taken = await db.runnerEngineRun.updateMany({
            where: { id: run.id, state: "queued" },
            data: { state: "running" }
        });
        return taken.count === 1;
    });
}

export async function runEngine(now = Date.now()): Promise<void> {
    const repos = await prisma.runnerCiState.findMany({
        where: { engine: true },
        select: { repoKey: true, level: true }
    });
    // Switched on nowhere and nothing left over: there is nothing to do.
    if (repos.length === 0 && (await activeRuns()).length === 0) return;

    if (repos.length > 0) await planEvents(repos, now);
    await watchJobs(now);
    for (const run of await activeRuns()) {
        try {
            if (run.state === "queued") {
                if (!(await admit(run))) continue;
                run.state = "running";
            }
            await advanceRun(run);
        } catch (error) {
            console.error("polaris: could not move a run on:", error);
        }
    }
    await startJobs(now);

    if (now - prunedAt < PRUNE_EVERY_MS) return;
    prunedAt = now;
    await prisma.runnerEngineRun.deleteMany({
        where: { state: "done", createdAt: { lt: new Date(now - KEEP_RUNS_MS) } }
    });
    await pruneActions(now);
}
