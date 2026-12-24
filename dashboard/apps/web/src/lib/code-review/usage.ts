/** What reviews ran over the last thirty days, per repository. Server-only. */

import { prisma } from "@polaris/db";
import { polarScope, type PolarOrg } from "@/lib/polar/shelf";

export const USAGE_DAYS = 30;

export interface RepoUsage {
    repoId: string;
    repoFullName: string;
    runs: number;
    posted: number;
    failed: number;
    tokens: number;
}

/** Pull request runs per repository, busiest first. */
export async function reviewUsage(ownerId: string, org: PolarOrg): Promise<RepoUsage[]> {
    const scope = polarScope(org);
    if (!scope) return [];
    const since = new Date(Date.now() - USAGE_DAYS * 24 * 60 * 60 * 1000);
    const groups = await prisma.agentRun.groupBy({
        by: ["repoId", "state"],
        where: { createdAt: { gte: since }, prNumber: { not: null }, repo: { ownerId, ...scope } },
        _count: { _all: true },
        _sum: { tokensIn: true, tokensOut: true }
    });
    if (groups.length === 0) return [];
    const names = await prisma.agentRepo.findMany({
        where: { id: { in: [...new Set(groups.map((group) => group.repoId))] } },
        select: { id: true, repoFullName: true }
    });
    const rows = new Map<string, RepoUsage>(
        names.map((repo) => [
            repo.id,
            {
                repoId: repo.id,
                repoFullName: repo.repoFullName,
                runs: 0,
                posted: 0,
                failed: 0,
                tokens: 0
            }
        ])
    );
    for (const group of groups) {
        const row = rows.get(group.repoId);
        if (!row) continue;
        row.runs += group._count._all;
        if (group.state === "succeeded") row.posted += group._count._all;
        if (group.state === "failed") row.failed += group._count._all;
        row.tokens += (group._sum.tokensIn ?? 0) + (group._sum.tokensOut ?? 0);
    }
    return [...rows.values()].sort((a, b) => b.runs - a.runs);
}
