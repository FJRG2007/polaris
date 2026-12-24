import { prisma } from "@polaris/db";
import * as scoping from "@/lib/github-installation-scope";
import { reviewSettingsFor } from "@/lib/agents/review-gate";
import { DEFAULT_REVIEW, linkedRepoAccess } from "@polaris/core";
import { githubAppInstallationToken, GitHubStatusError } from "@/lib/github-service";

export interface RunRepository {
    repoFullName: string;
    ownerId: string;
    push: string;
    review: string | null;
}

export async function runRepository(repoId: string): Promise<RunRepository | null> {
    return prisma.agentRepo.findUnique({
        where: { id: repoId },
        select: { repoFullName: true, ownerId: true, push: true, review: true }
    });
}

/** The repositories linked to this one that a run may read, without the owner
 *  and without the repository itself. */
export async function linkedRepositories(repo: RunRepository): Promise<string[]> {
    const review = await reviewSettingsFor(repo, { defaultBranch: null, head: null }).catch(
        () => DEFAULT_REVIEW
    );
    return linkedRepoAccess(repo.repoFullName, review.linkedRepos)?.read.slice(1) ?? [];
}

/**
 * A read-only token for the run's repository and `linked`, leaving out the ones
 * the installation does not reach: GitHub refuses the whole token over one of
 * them. Null when none is left.
 */
export async function linkedReadToken(
    repoFullName: string,
    linked: readonly string[]
): Promise<string | null> {
    const scoped = scoping.repositoryScope(repoFullName, scoping.CLONE_PERMISSIONS);
    if (!scoped || linked.length === 0) return null;
    const mint = async (repositories: readonly string[]): Promise<string | null> => {
        try {
            return await githubAppInstallationToken(scoped.owner, {
                ...scoped.scope,
                repositories
            });
        } catch (error) {
            if (error instanceof GitHubStatusError && error.status === 422) return null;
            throw error;
        }
    };
    const primary = scoped.scope.repositories;
    const whole = await mint([...primary, ...linked]);
    if (whole) return whole;
    const reachable: string[] = [];
    for (const name of linked) if (await mint([name])) reachable.push(name);
    return reachable.length > 0 ? mint([...primary, ...reachable]) : null;
}
