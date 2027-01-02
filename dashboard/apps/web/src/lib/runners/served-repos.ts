/**
 * The repositories the owner's pools serve, each once however many pools serve
 * it: what the Runners front page lists and what every per-repository read is
 * checked against.
 */

import { prisma } from "@polaris/db";
import { getGithubStatus, listGithubInstallations } from "@/lib/github-service";

export interface ServedPool {
    id: string;
    name: string;
    hostName: string | null;
    /** On, and reaching its machine. */
    up: boolean;
}

export interface RunningJob {
    id: string;
    /** The runner's name, as GitHub lists it on the job it took. */
    name: string;
    workflow: string | null;
    jobName: string | null;
    runId: string | null;
    actor: string | null;
    ref: string | null;
    sha: string | null;
}

export interface ServedRepo {
    /** "owner/repo", or the owner for an organization-level registration. */
    key: string;
    owner: string;
    repo: string | null;
    pools: ServedPool[];
    running: RunningJob[];
    queued: number;
}

export async function listServedRepos(ownerId: string): Promise<ServedRepo[]> {
    const pools = await prisma.runnerPool.findMany({
        where: { ownerId },
        include: {
            host: { select: { name: true } },
            targets: true,
            jobs: { where: { state: "busy" } }
        },
        orderBy: { createdAt: "asc" }
    });
    const found = new Map<string, ServedRepo>();
    for (const pool of pools) {
        for (const target of pool.targets) {
            const held = found.get(target.key) ?? {
                key: target.key,
                owner: target.owner,
                repo: target.repo,
                pools: [],
                running: [],
                queued: 0
            };
            held.pools.push({
                id: pool.id,
                name: pool.name,
                hostName: pool.host?.name ?? null,
                up: pool.enabled && pool.error === null && target.blocked === null
            });
            // Each pool counts the same waiting jobs, so the count is not summed.
            held.queued = Math.max(held.queued, target.queued);
            for (const job of pool.jobs) {
                const key = job.targetRepo ? `${job.targetOwner}/${job.targetRepo}` : job.targetOwner;
                if (key !== target.key) continue;
                const { id, name, workflow, jobName, runId, actor, ref, sha } = job;
                held.running.push({ id, name, workflow, jobName, runId, actor, ref, sha });
            }
            found.set(target.key, held);
        }
    }
    return [...found.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/** One of the owner's repositories by its key, or null. A repository name from
 *  the browser is never used without asking this. */
export async function findServedRepo(ownerId: string, key: string): Promise<(ServedRepo & { repo: string }) | null> {
    const found = (await listServedRepos(ownerId)).find((entry) => entry.key === key);
    return found?.repo ? { ...found, repo: found.repo } : null;
}

/** False only when the GitHub App is known to lack Actions: write for this
 *  owner. A token's permissions cannot be read, so it is offered and GitHub has
 *  the last word. */
export async function canWriteActions(owner: string): Promise<boolean> {
    return canWrite(owner, "actions");
}

/** The same question for any permission the App asks for. */
export async function canWrite(owner: string, permission: "actions" | "deployments"): Promise<boolean> {
    if ((await getGithubStatus()).method !== "app") return true;
    const install = (await listGithubInstallations()).find((entry) => entry.login.toLowerCase() === owner.toLowerCase());
    return !install || install.permissions[permission] === "write";
}
