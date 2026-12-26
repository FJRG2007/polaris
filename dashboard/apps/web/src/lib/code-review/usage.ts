/** What reviews ran over the last thirty days, per repository. Server-only. */

import { prisma } from "@polaris/db";
import { gitlabReviewOn } from "@/lib/code-review/gitlab-review";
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

/** Merge request reviews per GitLab project. GitLab keeps no token counts. */
async function gitlabUsage(ownerId: string, since: Date): Promise<RepoUsage[]> {
    const groups = await prisma.gitlabReviewRun.groupBy({
        by: ["repoId", "state"],
        where: { createdAt: { gte: since }, repo: { ownerId } },
        _count: { _all: true }
    });
    if (groups.length === 0) return [];
    const names = await prisma.gitlabReviewRepo.findMany({
        where: { id: { in: [...new Set(groups.map((group) => group.repoId))] } },
        select: { id: true, fullName: true }
    });
    return names.map((repo) => {
        const mine = groups.filter((group) => group.repoId === repo.id);
        const count = (state?: string) =>
            mine
                .filter((group) => !state || group.state === state)
                .reduce((sum, group) => sum + group._count._all, 0);
        return {
            repoId: repo.id,
            repoFullName: repo.fullName,
            runs: count(),
            posted: count("succeeded"),
            failed: count("failed"),
            tokens: 0
        };
    });
}

/** How many GitLab projects have their merge requests reviewed. */
export async function reviewedGitlabProjects(ownerId: string): Promise<number> {
    const byDefault = await gitlabReviewOn(ownerId, null);
    return prisma.gitlabReviewRepo.count({
        where: {
            ownerId,
            ...(byDefault
                ? { OR: [{ pullRequests: true }, { pullRequests: null }] }
                : { pullRequests: true })
        }
    });
}

/** Pull and merge request runs per repository, busiest first. */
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
    const gitlab = await gitlabUsage(ownerId, since);
    const busiest = (rows: RepoUsage[]) => rows.sort((a, b) => b.runs - a.runs);
    if (groups.length === 0) return busiest(gitlab);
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
    return busiest([...rows.values(), ...gitlab]);
}
