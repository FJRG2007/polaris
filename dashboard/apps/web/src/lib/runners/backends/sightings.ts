/** Writing what a provider-booted runner turned out to run. The guard records it
 *  on the machine, which Polaris cannot read there, so it comes from GitHub. */

import { prisma } from "@polaris/db";
import type { JobSighting } from "./demand";

export async function recordSighting(job: JobSighting): Promise<void> {
    await prisma.runnerJob.updateMany({
        where: { name: job.runnerName, backendId: { not: null }, workflow: null },
        data: {
            workflow: job.workflow,
            jobName: job.jobName,
            runId: /^\d+$/.test(job.runId) ? job.runId : null,
            ref: job.ref,
            sha: job.sha
        }
    });
}
