/**
 * Whether every pool that could take a repository's job would turn a fork's pull
 * request away on the machine. Approving such a run must never be the thing
 * that puts outside code on the operator's own machines; the refusal itself is
 * the guard in `runner-policy` and is not changed here.
 */

import { prisma } from "@polaris/db";
import { policyFor } from "./runner-repo-config";

export async function machinesRefuseForks(owner: string, repo: string): Promise<boolean> {
    const keys = [`${owner}/${repo}`, owner];
    const pools = await prisma.runnerPool.findMany({
        where: { targets: { some: { key: { in: keys } } } },
        select: { id: true, targets: { where: { key: { in: keys } }, select: { key: true } } }
    });
    for (const pool of pools) {
        for (const target of pool.targets) {
            const policy = await policyFor(pool.id, target.key);
            // "other" lets review events through unguarded once pull requests are off.
            const guarded = policy.events.includes("pull_request") || !policy.events.includes("other");
            if (policy.allowForks || !guarded) return false;
        }
    }
    // A runner holds the rules it was started with, so one older than the rules may still accept forks.
    const [rules, live] = await Promise.all([
        prisma.runnerRepoConfig.findMany({
            where: { key: { in: keys }, poolId: { in: pools.map((pool) => pool.id) } },
            select: { poolId: true, key: true, updatedAt: true }
        }),
        prisma.runnerJob.findMany({
            where: {
                poolId: { in: pools.map((pool) => pool.id) },
                targetOwner: owner,
                OR: [{ targetRepo: repo }, { targetRepo: null }],
                state: { in: ["starting", "idle"] }
            },
            select: { poolId: true, targetRepo: true, startedAt: true }
        })
    ]);
    return !live.some((job) =>
        rules.some(
            (rule) =>
                rule.poolId === job.poolId &&
                rule.key === (job.targetRepo ? `${owner}/${job.targetRepo}` : owner) &&
                job.startedAt <= rule.updatedAt
        )
    );
}
