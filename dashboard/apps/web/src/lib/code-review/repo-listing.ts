/**
 * The repositories the Code review page lists, one page at a time, with
 * whether each is reviewed on its own.
 *
 * GitLab searches and pages on its side. GitHub has no search over the
 * repositories an App installation reaches, so that list is read once per
 * person, kept for a minute, and searched and paged here on the server - the
 * browser only ever holds one page.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import type { GithubRepo } from "@/lib/github-service";
import { gitlabReviewOn, gitlabReviewRows } from "@/lib/code-review/gitlab-review";
import { githubCredentialsForUser, listReposForUser } from "@/lib/github-access";
import { gitlabTokenForUser, listGitlabProjects } from "@/lib/code-review/gitlab-api";
import {
    getPlatformAgentDefaults,
    GENERAL_SCOPE,
    scopeOf
} from "@/lib/agents/agent-defaults-service";

/** Repositories on one page. */
export const CODE_REVIEW_PAGE = 20;

export interface CodeReviewRepoRow {
    provider: core.CodeReviewProvider;
    fullName: string;
    /** GitLab's project id; null on GitHub. */
    projectId: number | null;
    private: boolean;
    /** Whether its pull or merge requests are reviewed on their own now. */
    on: boolean;
    /** The repository's own switch; null follows the personal default. */
    own: boolean | null;
    /** The repository bot's row for a GitHub repository already added, for its detailed settings. */
    repoId: string | null;
    /** What went wrong last on it, as stored; null when nothing did. */
    error: string | null;
}

export interface CodeReviewRepoPage {
    connected: boolean;
    repos: CodeReviewRepoRow[];
    /** Where the next page starts, or null on the last one. */
    next: string | null;
}

const LIST_TTL_MS = 60_000;
const githubLists = new Map<string, { at: number; repos: GithubRepo[] }>();

/** This person's reachable GitHub repositories, read at most once a minute. */
async function githubList(userId: string, fresh: boolean): Promise<GithubRepo[]> {
    const cached = githubLists.get(userId);
    if (!fresh && cached && Date.now() - cached.at < LIST_TTL_MS) return cached.repos;
    let repos: GithubRepo[];
    try {
        repos = await listReposForUser(userId);
    } catch (error) {
        if (!cached) throw error;
        return cached.repos;
    }
    githubLists.set(userId, { at: Date.now(), repos });
    // Bounded: one entry per person who opened the page in the last minute.
    for (const [key, entry] of githubLists)
        if (Date.now() - entry.at > LIST_TTL_MS) githubLists.delete(key);
    return repos;
}

/** Forget a person's cached list, after something that changes it. */
export function forgetGithubList(userId: string): void {
    githubLists.delete(userId);
}

/** Search and page a list here, by an offset cursor. Pure. */
export function pageOf<T extends { fullName: string }>(
    all: readonly T[],
    search: string,
    cursor: string | null
): { items: T[]; next: string | null } {
    const term = search.trim().toLowerCase();
    const matching = term ? all.filter((repo) => repo.fullName.toLowerCase().includes(term)) : all;
    const start = Math.max(0, Number.parseInt(cursor ?? "0", 10) || 0);
    const items = matching.slice(start, start + CODE_REVIEW_PAGE);
    const end = start + items.length;
    return { items, next: end < matching.length ? String(end) : null };
}

/** Whether pull requests start runs, for each repository: its own switch, its
 *  account's tier, the person's own, then the deployment's. */
export async function githubPullRequestsResolver(
    ownerId: string
): Promise<(fullName: string, own: boolean | null) => boolean> {
    const [tiers, platform] = await Promise.all([
        prisma.agentDefaults.findMany({
            where: { ownerId },
            select: { scope: true, pullRequests: true }
        }),
        getPlatformAgentDefaults()
    ]);
    const byScope = new Map(tiers.map((tier) => [tier.scope, tier.pullRequests]));
    return (fullName, own) =>
        core.resolveAgentPolicy(
            { pullRequests: own, issues: null, gate: null },
            { pullRequests: byScope.get(scopeOf(fullName)) ?? null, issues: null, gate: null },
            { pullRequests: byScope.get(GENERAL_SCOPE) ?? null, issues: null, gate: null },
            { pullRequests: platform.pullRequests, issues: null, gate: null }
        ).pullRequests;
}

async function githubPage(
    userId: string,
    query: core.CodeReviewRepoQuery
): Promise<CodeReviewRepoPage> {
    const credentials = await githubCredentialsForUser(userId);
    if (credentials.length === 0) return { connected: false, repos: [], next: null };
    // A fresh read on the first page of a new search, so a repository created a
    // moment ago is found by name.
    const all = await githubList(userId, query.cursor === null && query.search !== "");
    const { items, next } = pageOf(all, query.search, query.cursor);
    const [rows, pullRequestsOf] = await Promise.all([
        prisma.agentRepo.findMany({
            where: { ownerId: userId, repoFullName: { in: items.map((repo) => repo.fullName) } },
            select: { id: true, repoFullName: true, enabled: true, pullRequests: true, error: true }
        }),
        githubPullRequestsResolver(userId)
    ]);
    const stored = new Map(rows.map((row) => [row.repoFullName.toLowerCase(), row]));
    return {
        connected: true,
        next,
        repos: items.map((repo) => {
            const row = stored.get(repo.fullName.toLowerCase());
            return {
                provider: "github",
                fullName: repo.fullName,
                projectId: null,
                private: repo.private,
                // Nothing reviews a repository the bot is not on, whatever the default says.
                on: row ? row.enabled && pullRequestsOf(repo.fullName, row.pullRequests) : false,
                own: row ? row.pullRequests : null,
                repoId: row?.id ?? null,
                error: row?.error ?? null
            };
        })
    };
}

async function gitlabPage(
    userId: string,
    query: core.CodeReviewRepoQuery
): Promise<CodeReviewRepoPage> {
    const token = await gitlabTokenForUser(userId);
    if (!token) return { connected: false, repos: [], next: null };
    const page = Math.max(1, Number.parseInt(query.cursor ?? "1", 10) || 1);
    const { projects, next } = await listGitlabProjects(token, { search: query.search, page });
    // The default is the same for every project of one owner: asked once.
    const [rows, byDefault] = await Promise.all([
        gitlabReviewRows(
            userId,
            projects.map((project) => project.id)
        ),
        gitlabReviewOn(userId, null)
    ]);
    return {
        connected: true,
        next: next === null ? null : String(next),
        repos: projects.map((project) => {
            const row = rows.get(project.id);
            const own = row?.pullRequests ?? null;
            return {
                provider: "gitlab",
                fullName: project.fullName,
                projectId: project.id,
                private: project.private,
                // A project with no webhook yet hears nothing: on only once it has a row.
                on: row ? (own ?? byDefault) : false,
                own,
                repoId: null,
                error: row?.error ?? null
            };
        })
    };
}

/** One page of one provider's repositories for this person. */
export function listCodeReviewRepos(
    userId: string,
    query: core.CodeReviewRepoQuery
): Promise<CodeReviewRepoPage> {
    return query.provider === "gitlab" ? gitlabPage(userId, query) : githubPage(userId, query);
}
