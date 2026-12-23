/**
 * The open pull requests of the repositories code review is connected to, each
 * with where its review stands, and what the Pull requests page can do to one.
 *
 * GitHub is read one page of one repository at a time, newest activity first, so
 * a page of the screen costs a bounded number of calls however many
 * repositories are connected.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { polarScope, type PolarOrg } from "@/lib/polar/shelf";
import { publicRunReason } from "@/lib/agents/run-status-comment";
import { githubAppHandle, githubAppInstallationToken } from "@/lib/github-service";

/** Rows a page aims for, and the most repositories one page reads to get them. */
export const PULLS_PAGE_SIZE = 20;
const REPOS_PER_PAGE = 6;
/** The most pull requests one repository keeps paused; the oldest drop off. */
export const SKIPPED_MOST = 500;
const TIMEOUT_MS = 10_000;
/** Threads resolved in one request to GitHub. */
const THREADS_PER_REQUEST = 25;

const pullSchema = z.object({
    number: z.number().int().positive(),
    title: z.string().catch(""),
    state: z.string(),
    draft: z.boolean().catch(false),
    updated_at: z.string(),
    user: z.object({ login: z.string() }).nullable().catch(null),
    head: z.object({
        sha: z.string(),
        repo: z.object({ full_name: z.string() }).nullable().catch(null)
    })
});
type Pull = z.infer<typeof pullSchema>;

export interface ReviewPullRun {
    id: string;
    state: string;
    /** Why it failed, in words anybody may read, or null. */
    reason: string | null;
}

export interface ReviewPull {
    repoId: string;
    repoFullName: string;
    number: number;
    title: string;
    author: string | null;
    draft: boolean;
    /** From a fork: nothing is run against its code. */
    fromFork: boolean;
    updatedAt: string;
    headSha: string;
    run: ReviewPullRun | null;
    /** The head commit of the last review that was posted, when it is known. */
    reviewedSha: string | null;
    paused: boolean;
}

export interface ReviewPullsPage {
    rows: ReviewPull[];
    next: string | null;
    /** Repositories GitHub would not list, named so an empty page is not read as "none open". */
    unreachable: string[];
}

export const pullsQuerySchema = z
    .object({
        repoId: z.string().uuid().nullable(),
        /** `owner/repo#page`: where the next page starts. */
        cursor: z
            .string()
            .max(250)
            .regex(/^[^#\s]+\/[^#\s]+#[1-9]\d{0,4}$/)
            .nullable()
    })
    .strict();

export const statesQuerySchema = z
    .object({
        pulls: z
            .array(z.object({ repoId: z.string().uuid(), number: z.number().int().positive() }))
            .min(1)
            .max(100)
    })
    .strict();

export const pullActionSchema = z
    .object({ repoId: z.string().uuid(), number: z.number().int().positive() })
    .strict();

const threadsSchema = z.object({
    data: z.object({
        repository: z.object({
            pullRequest: z.object({
                reviewThreads: z.object({
                    nodes: z.array(
                        z.object({
                            id: z.string(),
                            isResolved: z.boolean(),
                            comments: z.object({
                                nodes: z.array(
                                    z.object({
                                        author: z.object({ login: z.string() }).nullable()
                                    })
                                )
                            })
                        })
                    )
                })
            })
        })
    })
});

/** One answer per thread asked for; GitHub leaves null the ones it refused. */
const resolvedSchema = z.object({
    data: z.record(
        z.object({ thread: z.object({ isResolved: z.boolean() }).nullable() }).nullable()
    )
});

/**
 * Resolve the review threads this app opened on one pull request, up to the
 * latest hundred. Threads people opened are theirs to resolve. Says how many of
 * them were resolved, or null when GitHub would not say or refused them all.
 */
export async function resolveReviewThreads(
    repoFullName: string,
    number: number
): Promise<{ resolved: number; total: number } | null> {
    const [owner, name] = repoFullName.split("/");
    const handle = (await githubAppHandle())?.toLowerCase();
    if (!owner || !name || !handle) return null;
    try {
        const token = await githubAppInstallationToken(owner, {
            repositories: [name],
            permissions: { pull_requests: "write" }
        });
        if (!token) return null;
        const graphql = async (query: string, variables: Record<string, unknown>) => {
            const response = await fetch("https://api.github.com/graphql", {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json",
                    "User-Agent": "polaris"
                },
                body: JSON.stringify({ query, variables }),
                cache: "no-store",
                signal: AbortSignal.timeout(TIMEOUT_MS)
            });
            return response.ok ? ((await response.json()) as unknown) : null;
        };
        const listed = threadsSchema.parse(
            await graphql(
                `
                    query ($owner: String!, $name: String!, $number: Int!) {
                        repository(owner: $owner, name: $name) {
                            pullRequest(number: $number) {
                                reviewThreads(last: 100) {
                                    nodes {
                                        id
                                        isResolved
                                        comments(first: 1) {
                                            nodes {
                                                author {
                                                    login
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                `,
                { owner, name, number }
            )
        );
        // GraphQL names a bot without the `[bot]` REST adds to it.
        const ours = listed.data.repository.pullRequest.reviewThreads.nodes.filter(
            (thread) =>
                !thread.isResolved &&
                thread.comments.nodes[0]?.author?.login.toLowerCase().replace("[bot]", "") ===
                    handle
        );
        let resolved = 0;
        for (let start = 0; start < ours.length; start += THREADS_PER_REQUEST) {
            const batch = ours.slice(start, start + THREADS_PER_REQUEST);
            const declared = batch.map((_, at) => `$t${at}: ID!`).join(", ");
            const mutations = batch.map(
                (_, at) =>
                    `t${at}: resolveReviewThread(input: { threadId: $t${at} }) { thread { isResolved } }`
            );
            const answer = resolvedSchema.safeParse(
                await graphql(
                    `mutation(${declared}) { ${mutations.join(" ")} }`,
                    Object.fromEntries(batch.map((thread, at) => [`t${at}`, thread.id]))
                ).catch(() => null)
            );
            if (!answer.success) break;
            resolved += Object.values(answer.data.data).filter(
                (done) => done?.thread?.isResolved
            ).length;
        }
        return ours.length > 0 && resolved === 0 ? null : { resolved, total: ours.length };
    } catch {
        return null;
    }
}

async function githubRead(repoFullName: string, path: string): Promise<unknown | null> {
    const [owner, name] = repoFullName.split("/");
    if (!owner || !name) return null;
    try {
        const token = await githubAppInstallationToken(owner, {
            repositories: [name],
            permissions: { pull_requests: "read" }
        });
        if (!token) return null;
        const response = await fetch(
            `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}${path}`,
            {
                headers: {
                    Authorization: `Bearer ${token}`,
                    Accept: "application/vnd.github+json",
                    "User-Agent": "polaris",
                    "X-GitHub-Api-Version": "2022-11-28"
                },
                cache: "no-store",
                signal: AbortSignal.timeout(TIMEOUT_MS)
            }
        );
        return response.ok ? await response.json() : null;
    } catch {
        return null;
    }
}

/** One pull request as GitHub has it now, or null when it would not say. */
export async function readReviewPull(repoFullName: string, number: number): Promise<Pull | null> {
    const parsed = pullSchema.safeParse(await githubRead(repoFullName, `/pulls/${number}`));
    return parsed.success ? parsed.data : null;
}

export function isForkPull(pull: Pull, repoFullName: string): boolean {
    return pull.head.repo?.full_name.toLowerCase() !== repoFullName.toLowerCase();
}

/** The repositories of this person's shelf that are reviewed, by name. */
export async function reviewRepoNames(
    ownerId: string,
    org: PolarOrg
): Promise<Array<{ id: string; repoFullName: string }>> {
    const scope = polarScope(org);
    if (!scope) return [];
    return prisma.agentRepo.findMany({
        where: { ownerId, ...scope, enabled: true },
        select: { id: true, repoFullName: true },
        orderBy: { repoFullName: "asc" }
    });
}

export async function listReviewPulls(
    ownerId: string,
    org: PolarOrg,
    query: z.infer<typeof pullsQuerySchema>
): Promise<ReviewPullsPage> {
    const empty: ReviewPullsPage = { rows: [], next: null, unreachable: [] };
    const scope = polarScope(org);
    if (!scope) return empty;
    const [from, fromPage] = query.cursor ? query.cursor.split("#") : [null, "1"];
    const repos = await prisma.agentRepo.findMany({
        where: {
            ownerId,
            ...scope,
            enabled: true,
            ...(query.repoId ? { id: query.repoId } : {}),
            ...(from ? { repoFullName: { gte: from } } : {})
        },
        select: { id: true, repoFullName: true, skippedPrs: true },
        orderBy: { repoFullName: "asc" },
        take: REPOS_PER_PAGE + 1
    });

    const found: Array<{ repo: (typeof repos)[number]; pull: Pull }> = [];
    const unreachable: string[] = [];
    let next: string | null = null;
    for (const [index, repo] of repos.entries()) {
        if (index >= REPOS_PER_PAGE || found.length >= PULLS_PAGE_SIZE) {
            next = `${repo.repoFullName}#1`;
            break;
        }
        const page = repo.repoFullName === from ? Number(fromPage) : 1;
        const listed = z
            .array(pullSchema)
            .safeParse(
                await githubRead(
                    repo.repoFullName,
                    `/pulls?state=open&sort=updated&direction=desc&per_page=${PULLS_PAGE_SIZE}&page=${page}`
                )
            );
        if (!listed.success) {
            unreachable.push(repo.repoFullName);
            continue;
        }
        found.push(...listed.data.map((pull) => ({ repo, pull })));
        if (listed.data.length === PULLS_PAGE_SIZE) {
            next = `${repo.repoFullName}#${page + 1}`;
            break;
        }
    }
    if (found.length === 0) return { rows: [], next, unreachable };

    const where = {
        OR: found.map(({ repo, pull }) => ({ repoId: repo.id, prNumber: pull.number }))
    };
    const states = await runStates(where);

    const rows = found.map(({ repo, pull }): ReviewPull => {
        const state = states(repo.id, pull.number);
        return {
            repoId: repo.id,
            repoFullName: repo.repoFullName,
            number: pull.number,
            title: pull.title,
            author: pull.user?.login ?? null,
            draft: pull.draft,
            fromFork: isForkPull(pull, repo.repoFullName),
            updatedAt: pull.updated_at,
            headSha: pull.head.sha,
            ...state,
            paused: repo.skippedPrs.includes(pull.number)
        };
    });
    return { rows, next, unreachable };
}

/** How a run reads on the page. */
type RunStates = (repoId: string, number: number) => Pick<ReviewPull, "run" | "reviewedSha">;

/** The latest run, and the last commit reviewed, of each pull request in `where`. */
async function runStates(where: {
    OR: Array<{ repoId: string; prNumber: number }>;
}): Promise<RunStates> {
    const select = {
        id: true,
        repoId: true,
        prNumber: true,
        state: true,
        error: true,
        failureKind: true,
        headSha: true
    } as const;
    const [latest, reviewed] = await Promise.all([
        prisma.agentRun.findMany({
            where,
            select,
            orderBy: [{ repoId: "asc" }, { prNumber: "asc" }, { createdAt: "desc" }],
            distinct: ["repoId", "prNumber"]
        }),
        prisma.agentRun.findMany({
            // Only a review reviews a commit: a Task or Build run on the pull
            // request succeeds without having looked at it.
            where: {
                ...where,
                state: "succeeded",
                mode: { in: ["Review", "IncrementalReview"] },
                headSha: { not: null }
            },
            select,
            orderBy: [{ repoId: "asc" }, { prNumber: "asc" }, { createdAt: "desc" }],
            distinct: ["repoId", "prNumber"]
        })
    ]);
    const key = (repoId: string, number: number | null) => `${repoId}#${number}`;
    const latestBy = new Map(latest.map((run) => [key(run.repoId, run.prNumber), run]));
    const reviewedBy = new Map(reviewed.map((run) => [key(run.repoId, run.prNumber), run]));
    return (repoId, number) => {
        const run = latestBy.get(key(repoId, number));
        return {
            run: run
                ? {
                      id: run.id,
                      state: run.state,
                      reason:
                          run.state === "failed"
                              ? publicRunReason(run.error, run.failureKind)
                              : null
                  }
                : null,
            reviewedSha: reviewedBy.get(key(repoId, number))?.headSha ?? null
        };
    };
}

export type ReviewState = Pick<ReviewPull, "repoId" | "number" | "run" | "reviewedSha">;

/** Where the reviews of these pull requests stand. Database only; a repository
 *  that is not this person's is left out. */
export async function readReviewStates(
    ownerId: string,
    pulls: Array<{ repoId: string; number: number }>
): Promise<ReviewState[]> {
    const owned = await prisma.agentRepo.findMany({
        where: { ownerId, id: { in: [...new Set(pulls.map((pull) => pull.repoId))] } },
        select: { id: true }
    });
    const mine = new Set(owned.map((repo) => repo.id));
    const asked = pulls.filter((pull) => mine.has(pull.repoId));
    if (asked.length === 0) return [];
    const states = await runStates({
        OR: asked.map((pull) => ({ repoId: pull.repoId, prNumber: pull.number }))
    });
    return asked.map(({ repoId, number }) => ({ repoId, number, ...states(repoId, number) }));
}

/** Pause or resume automatic reviews of one pull request. False when the
 *  repository is not this person's. One statement, so two pauses at once cannot
 *  overwrite each other; the oldest drop off past `SKIPPED_MOST`. */
export async function setPullPaused(
    ownerId: string,
    repoId: string,
    number: number,
    paused: boolean
): Promise<boolean> {
    const changed = paused
        ? await prisma.$executeRaw`UPDATE "AgentRepo" SET "skippedPrs" = (array_append(array_remove("skippedPrs", ${number}::int), ${number}::int))[GREATEST(cardinality(array_remove("skippedPrs", ${number}::int)) + 2 - ${SKIPPED_MOST}::int, 1):] WHERE "id" = ${repoId}::uuid AND "ownerId" = ${ownerId}::uuid`
        : await prisma.$executeRaw`UPDATE "AgentRepo" SET "skippedPrs" = array_remove("skippedPrs", ${number}::int) WHERE "id" = ${repoId}::uuid AND "ownerId" = ${ownerId}::uuid`;
    return changed > 0;
}
