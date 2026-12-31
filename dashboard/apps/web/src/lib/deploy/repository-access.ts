/**
 * Reading and cloning the repository somebody points a service at, whichever
 * server it is on. GitHub's half is `github-access` and the rest is `forges`;
 * a caller here does not have to know which one answered.
 *
 * Server-only.
 */

import * as github from "../github-service";
import * as forgeAccess from "../forges/access";
import * as githubAccess from "../github-access";
import { parseGithubRepo } from "../repo-reference";
import { forgeReader, readRepo } from "../forges/client";

/** Why this person may not point a service at `repoUrl`, or null when they may. */
export async function repoChoiceRefusal(
    chooser: githubAccess.RepoChooser,
    ownerId: string,
    repoUrl: string
): Promise<string | null> {
    return parseGithubRepo(repoUrl)
        ? githubAccess.githubRepoChoiceRefusal(chooser, ownerId, repoUrl)
        : forgeAccess.forgeRepoChoiceRefusal(chooser, ownerId, repoUrl);
}

/** Why a deploy cannot reach its own source, or null when it can. */
export async function repoReach(userId: string | null, repoUrl: string): Promise<string | null> {
    return parseGithubRepo(repoUrl)
        ? githubAccess.githubRepoReach(userId, repoUrl)
        : forgeAccess.forgeRepoReach(userId, repoUrl);
}

/** Who a build clones as, and how to explain a clone that was refused. */
export async function cloneAccess(
    ownerId: string,
    repoUrl: string
): Promise<{
    identity: githubAccess.CloneIdentity | null;
    explain: () => Promise<string | null>;
} | null> {
    // The address decides, read with anchored parsers: what hangs on the answer
    // is whether a token is handed over, and `https://elsewhere.example/github.com/o/r`
    // contains the words.
    const repo = parseGithubRepo(repoUrl);
    if (repo)
        return {
            identity: await githubAccess.githubCloneIdentity(ownerId, repo.owner),
            explain: () => githubAccess.githubCloneProblem(ownerId, repo.owner, repo.repo)
        };
    const found = await forgeAccess.forgeRepository(ownerId, repoUrl);
    if (!found) return null;
    return {
        identity: forgeAccess.forgeCloneIdentity(found),
        explain: () => forgeAccess.forgeRepoReach(ownerId, repoUrl)
    };
}

/** One branch of a repository, read as this person. Null on a server that can
 *  only be cloned from. */
export async function repoReaderFor(
    userId: string,
    repoUrl: string,
    branch: string
): Promise<github.RepoReader | null> {
    const repo = parseGithubRepo(repoUrl);
    if (repo) {
        const token = await githubAccess.githubTokenForUser(userId, repo.owner);
        return github.githubReader(repo.owner, repo.repo, branch, token);
    }
    const found = await forgeAccess.forgeRepository(userId, repoUrl);
    return found ? forgeReader(found.forge, found.path, branch) : null;
}

/** A repository named by its address, as the picker lists one. Null when this
 *  person cannot see it or its server is not one that can be asked. */
export async function repoAt(userId: string, repoUrl: string) {
    const found = await forgeAccess.forgeRepository(userId, repoUrl);
    return found ? readRepo(found.forge, found.path).catch(() => null) : null;
}
