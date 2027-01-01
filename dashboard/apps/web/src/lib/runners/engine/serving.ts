/**
 * The pools that can take a repository's engine jobs, under the same limits and
 * policy as their GitHub runners, and what those jobs occupy in them.
 */

import { prisma } from "@polaris/db";
import { github } from "../ci-repos";
import { parseLabels } from "../runner-labels";
import { secretsForTarget } from "../runner-secrets";
import { policyFor, visibilityOf } from "../runner-repo-config";
import { repoServingRefusal, type RunnerRepoPolicy } from "@polaris/core";

/** What a job is refused for, in words its run keeps. */
export class EngineRefusal extends Error {}

export const ENGINE_LIVE = ["starting", "running"];

/** Enabled contained pools serving the repository: a job needs a throwaway
 *  container, which is the one thing a workspace pool does not give. */
export function servingPools(repoKey: string) {
    return prisma.runnerPool.findMany({
        where: { enabled: true, isolation: "container", targets: { some: { key: repoKey } } },
        include: { targets: { where: { key: repoKey } } },
        orderBy: { name: "asc" }
    });
}

export type ServingPool = Awaited<ReturnType<typeof servingPools>>[number];

export const poolLabels = (pool: ServingPool) => parseLabels(pool.labels);

/** The pool's answer on this repository and event, as the guard would give it. */
export async function allowedBy(pool: ServingPool, repoKey: string, event: string): Promise<RunnerRepoPolicy> {
    const policy = await policyFor(pool.id, repoKey);
    const refusal = repoServingRefusal(policy, visibilityOf(pool.targets[0]?.visibility ?? null));
    if (refusal) throw new EngineRefusal(refusal);
    if (!(policy.events as readonly string[]).includes(event)) {
        throw new EngineRefusal(`Jobs started by '${event}' are not allowed on this runner.`);
    }
    return policy;
}

/** The secrets its jobs may read: the copies kept in Polaris. */
export async function heldSecrets(pool: ServingPool, repoKey: string): Promise<Record<string, string>> {
    const policy = await policyFor(pool.id, repoKey);
    return secretsForTarget(pool.id, repoKey, { allowed: policy.secrets });
}

/** The repository's Actions variables, as GitHub holds them now. */
export async function repositoryVariables(repoKey: string): Promise<Record<string, string>> {
    const [owner = "", repo = ""] = repoKey.split("/");
    const found: Record<string, string> = {};
    for (let page = 1; page <= 17; page++) {
        const res = await github({ owner, repo }, `/actions/variables?per_page=30&page=${page}`);
        if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
        const body = (await res.json()) as { variables?: Array<{ name?: unknown; value?: unknown }> };
        const list = body.variables ?? [];
        for (const { name, value } of list) {
            if (typeof name === "string" && typeof value === "string") found[name] = value;
        }
        if (list.length < 30) break;
    }
    return found;
}

/** Engine jobs holding a place in a pool, and those waiting for one of its
 *  repositories. Its GitHub runners make room for both. */
export async function engineDemand(
    poolId: string,
    repoKeys: readonly string[]
): Promise<{ held: number; waiting: number }> {
    const [held, waiting] = await Promise.all([
        prisma.runnerEngineJob.count({ where: { poolId, state: { in: ENGINE_LIVE } } }),
        prisma.runnerEngineJob.count({
            where: { state: "queued", run: { state: "running", repoKey: { in: [...repoKeys] } } }
        })
    ]);
    return { held, waiting };
}

/** The containers of engine jobs on a machine, which its sweep must leave alone. */
export async function engineContainerNames(hostId: string | null): Promise<string[]> {
    const rows = await prisma.runnerEngineJob.findMany({
        where: { hostId, state: { in: ENGINE_LIVE } },
        select: { container: true }
    });
    return rows.flatMap((row) => (row.container ? [row.container] : []));
}
