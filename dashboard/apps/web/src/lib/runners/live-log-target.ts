/** Which of the owner's runners has a job, if it is one whose disk can be read. */

import { prisma } from "@polaris/db";

export type LiveTarget =
    | { state: "local"; container: string }
    /** On a registered server, which is not read from here. */
    | { state: "remote" }
    /** No live contained runner of this person's has it. */
    | { state: "github" };

export async function liveTarget(ownerId: string, owner: string, repo: string, runnerName: string): Promise<LiveTarget> {
    const job = await prisma.runnerJob.findFirst({
        where: {
            name: runnerName,
            isolation: "container",
            state: { in: ["starting", "idle", "busy"] },
            targetOwner: owner,
            OR: [{ targetRepo: repo }, { targetRepo: null }],
            pool: { ownerId, targets: { some: { key: { in: [`${owner}/${repo}`, owner] } } } }
        },
        select: { handle: true, pool: { select: { hostId: true } } }
    });
    if (!job?.handle) return { state: "github" };
    return job.pool.hostId ? { state: "remote" } : { state: "local", container: job.handle };
}
