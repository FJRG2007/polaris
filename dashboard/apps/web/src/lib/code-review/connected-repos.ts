/**
 * The repositories code review is connected to, one page at a time.
 *
 * What the home table lists: only repositories somebody connected, never the
 * host's whole catalog (that is the picker's job, and it is searched on the
 * host). GitHub's come first, then GitLab's, each in name order, so a cursor is
 * "the last name seen in this host" and a page is one indexed range read.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import type { CodeReviewProvider } from "@polaris/core";
import { polarScope, type PolarOrg } from "@/lib/polar/shelf";
import { getTranslations } from "@/lib/i18n/request";
import { repoModelNames } from "@/lib/code-review/model-names";
import { failureSentence, repoFailure } from "@/lib/code-review/run-problem";
import { isAutomaticRepoModel } from "@/lib/agents/repo-model";
import { gitlabReviewOn } from "@/lib/code-review/gitlab-review";
import { githubPullRequestsResolver } from "@/lib/code-review/repo-listing";

export const CONNECTED_PAGE = 25;

export interface ConnectedRepo {
    provider: CodeReviewProvider;
    fullName: string;
    /** GitLab's project id; null on GitHub. */
    projectId: number | null;
    /** The repository's own page, for GitHub; GitLab projects have only the switch. */
    repoId: string | null;
    private: boolean;
    /** Whether its pull or merge requests are reviewed on their own now. */
    on: boolean;
    lastRunAt: string | null;
    /** How the last run or review ended, or where it stands. */
    lastRunState: string | null;
    /** Where it runs (GitHub only). */
    execution: string | null;
    /** The model, in words: Automatic, or the catalog's name for it (GitHub only). `id` is the stored one. */
    model: { automatic: boolean; name: string | null; id: string | null } | null;
    error: string | null;
}

export interface ConnectedPage {
    items: ConnectedRepo[];
    next: string | null;
}

/** Where a page starts: which host, and the last name of the page before. */
function readCursor(cursor: string | null): { host: CodeReviewProvider; after: string } {
    if (cursor) {
        const [host, ...rest] = cursor.split(":");
        const after = rest.join(":");
        if (host === "github" || host === "gitlab") return { host, after };
    }
    return { host: "github", after: "" };
}

export async function connectedReposPage(
    userId: string,
    org: PolarOrg | undefined,
    input: { query: string; cursor: string | null; limit?: number }
): Promise<ConnectedPage> {
    const size = Math.min(Math.max(input.limit ?? CONNECTED_PAGE, 1), 100);
    const term = input.query.trim().slice(0, 120);
    const { host, after } = readCursor(input.cursor);
    const items: ConnectedRepo[] = [];
    let next: string | null = null;

    if (host === "github") {
        const scope = polarScope(org);
        const rows = scope
            ? await prisma.agentRepo.findMany({
                  where: {
                      ownerId: userId,
                      ...scope,
                      ...(term ? { repoFullName: { contains: term, mode: "insensitive" } } : {}),
                      ...(after ? { repoFullName: { gt: after, ...(term ? { contains: term, mode: "insensitive" } : {}) } } : {})
                  },
                  orderBy: { repoFullName: "asc" },
                  take: size + 1,
                  select: {
                      id: true,
                      repoFullName: true,
                      isPrivate: true,
                      execution: true,
                      model: true,
                      enabled: true,
                      pullRequests: true,
                      error: true,
                      runs: {
                          orderBy: { createdAt: "desc" },
                          take: 1,
                          select: { createdAt: true, state: true, error: true, failureKind: true }
                      }
                  }
              })
            : [];
        const page = rows.slice(0, size);
        const [pullRequestsOf, names, t] = await Promise.all([
            githubPullRequestsResolver(userId),
            repoModelNames(userId, page.map((row) => row.model)),
            getTranslations("agents")
        ]);
        for (const row of page) {
            const failure = repoFailure(row, row.runs[0]);
            const stored = isAutomaticRepoModel(row.model) ? null : row.model;
            items.push({
                provider: "github",
                fullName: row.repoFullName,
                projectId: null,
                repoId: row.id,
                private: row.isPrivate,
                on: row.enabled && pullRequestsOf(row.repoFullName, row.pullRequests),
                lastRunAt: row.runs[0]?.createdAt.toISOString() ?? null,
                lastRunState: row.runs[0]?.state ?? null,
                execution: row.execution,
                model: {
                    automatic: stored === null,
                    name: stored === null ? null : (names[stored] ?? stored),
                    id: stored
                },
                error: failure ? failureSentence(t, failure) : null
            });
        }
        if (rows.length > size) next = `github:${page[page.length - 1]?.repoFullName ?? ""}`;
        else if (items.length < size) return fillFromGitlab(userId, term, items, size);
        // Exactly full with no more GitHub rows: GitLab's start the next page.
        else next = "gitlab:";
        return { items, next };
    }
    return fillFromGitlab(userId, term, items, size, after);
}

/** GitLab's connected projects after `after`, until the page is full. */
async function fillFromGitlab(
    userId: string,
    term: string,
    items: ConnectedRepo[],
    size: number,
    after = ""
): Promise<ConnectedPage> {
    const room = size - items.length;
    const rows = await prisma.gitlabReviewRepo.findMany({
        where: {
            ownerId: userId,
            ...(term || after
                ? {
                      fullName: {
                          ...(term ? { contains: term, mode: "insensitive" as const } : {}),
                          ...(after ? { gt: after } : {})
                      }
                  }
                : {})
        },
        orderBy: { fullName: "asc" },
        take: room + 1,
        select: {
            fullName: true,
            projectId: true,
            isPrivate: true,
            pullRequests: true,
            error: true,
            reviews: {
                orderBy: { createdAt: "desc" },
                take: 1,
                select: { createdAt: true, state: true }
            }
        }
    });
    const page = rows.slice(0, room);
    const byDefault = page.length > 0 ? await gitlabReviewOn(userId, null) : false;
    for (const row of page)
        items.push({
            provider: "gitlab",
            fullName: row.fullName,
            projectId: row.projectId,
            repoId: null,
            private: row.isPrivate,
            on: row.pullRequests ?? byDefault,
            lastRunAt: row.reviews[0]?.createdAt.toISOString() ?? null,
            lastRunState: row.reviews[0]?.state ?? null,
            execution: null,
            model: null,
            error: row.error
        });
    return {
        items,
        next: rows.length > room ? `gitlab:${page[page.length - 1]?.fullName ?? ""}` : null
    };
}
