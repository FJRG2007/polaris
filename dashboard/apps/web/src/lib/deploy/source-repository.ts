/**
 * The repository a service is built from, on whichever server it is: GitHub,
 * GitLab, Gitea or Forgejo. What auto-deploy, previews and "behind by" ask of it
 * is the same everywhere, and is asked as whoever owns the project.
 *
 * Server-only.
 */

import * as forges from "../forges/client";
import * as github from "../github-service";
import type { RepoTag } from "./tags";
import { forgeRepository } from "../forges/access";
import { parseGithubRepo } from "../repo-reference";
import { githubTokenForOwner } from "../github-access";

export interface SourceRepository {
    /** "owner/repo" on GitHub; the server in front of it anywhere else. */
    readonly name: string;
    /** The commit a branch or a commit id names, or null when nobody would say. */
    latestCommit(ref: string): Promise<github.CommitInfo | null>;
    /** Paths changed between two commits. Empty is "could not tell". */
    changedFiles(base: string, head: string): Promise<string[]>;
    compare(base: string, head: string): Promise<github.CommitDistance | null>;
    openPulls(): Promise<github.OpenPullRequest[] | null>;
    pullIsOpen(number: number): Promise<boolean | null>;
    /** Null when nobody would say, which is not the same as having none. */
    tags(): Promise<RepoTag[] | null>;
}

/** Null for a repository on a server Polaris can only clone from. */
export async function sourceRepository(
    ownerId: string,
    repoUrl: string
): Promise<SourceRepository | null> {
    const parsed = parseGithubRepo(repoUrl);
    if (parsed) {
        const { owner, repo } = parsed;
        const token = await githubTokenForOwner(ownerId, owner);
        return {
            name: `${owner}/${repo}`,
            latestCommit: (ref) => github.getLatestCommit(owner, repo, ref, token),
            changedFiles: (base, head) => github.getChangedFiles(owner, repo, base, head, token),
            compare: (base, head) => github.compareCommits(owner, repo, base, head, token),
            openPulls: () => github.listOpenPullRequests(owner, repo, token),
            pullIsOpen: (number) => github.pullRequestIsOpen(owner, repo, number, token),
            tags: () => github.listRepoTags(owner, repo, token)
        };
    }
    const found = await forgeRepository(ownerId, repoUrl);
    if (!found) return null;
    const { forge, path, key } = found;
    return {
        name: key,
        latestCommit: (ref) => forges.latestCommit(forge, path, ref),
        changedFiles: (base, head) => forges.changedFiles(forge, path, base, head),
        compare: (base, head) => forges.compareCommits(forge, path, base, head),
        openPulls: () => forges.openPulls(forge, path),
        pullIsOpen: (number) => forges.pullIsOpen(forge, path, number),
        tags: () => forges.listTags(forge, path)
    };
}
