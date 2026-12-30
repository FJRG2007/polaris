/** Asking GitHub to run a run's failed jobs again. */

import { prisma } from "@polaris/db";
import { recordAudit } from "@/lib/audit-service";
import { runnerApiToken } from "@/lib/github-runners";

export type RerunResult = "started" | "unknown" | "refused" | "github";

/**
 * Re-run the failed jobs of the run a row of Runs belongs to. The run is read
 * from the owner's own row, so only a repository their runners served can be
 * named. The jobs are queued again with the same `runs-on`, so they come back to
 * the same runners.
 */
export async function rerunFailedJobs(ownerId: string, jobId: string): Promise<RerunResult> {
    const job = await prisma.runnerJob.findFirst({
        where: { id: jobId, pool: { ownerId } },
        select: { id: true, runId: true, targetOwner: true, targetRepo: true }
    });
    // The run id is transcribed by the job itself, so it is only ever digits.
    if (!job?.targetRepo || !job.runId || !/^\d+$/.test(job.runId)) return "unknown";
    let status: number;
    try {
        const token = await runnerApiToken(job.targetOwner, job.targetRepo);
        const res = await fetch(
            `https://api.github.com/repos/${encodeURIComponent(job.targetOwner)}/${encodeURIComponent(job.targetRepo)}/actions/runs/${job.runId}/rerun-failed-jobs`,
            {
                method: "POST",
                headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
                cache: "no-store",
                signal: AbortSignal.timeout(15_000)
            }
        );
        status = res.status;
    } catch {
        return "github";
    }
    if (status !== 201) return status === 403 || status === 422 ? "refused" : "github";
    await recordAudit({
        actorId: ownerId,
        action: "runner.run.rerun",
        targetType: "runnerJob",
        targetId: job.id,
        metadata: { repository: `${job.targetOwner}/${job.targetRepo}`, run: job.runId }
    });
    return "started";
}
