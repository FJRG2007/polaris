/**
 * The commit the last review of a pull request read, for a re-review to start
 * from. Server-only.
 */

import { prisma } from "@polaris/db";
import { parseReport } from "@/lib/agents/run-report";
import { REVIEW_MODES } from "@/lib/code-review/review-rule";

export async function lastReviewedSha(
    repoId: string,
    prNumber: number,
    notRunId: string
): Promise<string | null> {
    const runs = await prisma.agentRun.findMany({
        where: {
            repoId,
            prNumber,
            id: { not: notRunId },
            state: "succeeded",
            OR: [
                { mode: { in: [...REVIEW_MODES] } },
                { mode: null, trigger: { in: ["pr.opened", "pr.updated"] } }
            ]
        },
        orderBy: { createdAt: "desc" },
        select: { headSha: true, report: true },
        take: 10
    });
    for (const run of runs) {
        // What the review says it read; a run that posted none read its head.
        const sha = parseReport(run.report).review?.commit ?? run.headSha;
        if (sha) return sha;
    }
    return null;
}
