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

import {
    PULL_INVOLVEMENTS,
    PULL_LIFECYCLES,
    type PullInvolvement,
    type PullLifecycle
} from "./pull-filters";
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
/** Pages of a hundred threads read to resolve them: far past any real pull request. */
const THREAD_PAGES_MOST = 30;

/** The review states the list can be narrowed to. */
export const PULL_STATES = [
    "all",
    "reviewed",
    "reviewing",
    "failed",
    "unreviewed",
    "paused"
] as const;
export type PullStateFilter = (typeof PULL_STATES)[number];

const pullSchema = z.object({
    number: z.number().int().positive(),
    title: z.string().catch(""),
    state: z.string(),
    draft: z.boolean().catch(false),
    merged_at: z.string().nullable().catch(null),
    requested_reviewers: z.array(z.object({ login: z.string() })).catch([]),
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
    /** Review threads of this app still open; null when never reviewed or GitHub would not say. */
    openFindings: number | null;
    /** Only the latest hundred threads were counted, and there are more. */
    moreFindings: boolean;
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
            .nullable(),
        /** Title, repository, number or author. */
        query: z.string().trim().max(120).default(""),
        state: z.enum(PULL_STATES).default("all"),
        author: z.string().trim().max(60).default(""),
        lifecycle: z.enum(PULL_LIFECYCLES).default("open"),
        who: z.enum(PULL_INVOLVEMENTS).default("anyone"),
        /** Only pull requests with findings still open. */
        findings: z.boolean().default(false)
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

const threadSchema = z.object({
    id: z.string().catch(""),
    isResolved: z.boolean(),
    comments: z.object({
        nodes: z.array(z.object({ author: z.object({ login: z.string() }).nullable() }))
    })
});
type Thread = z.infer<typeof threadSchema>;

const threadsSchema = z.object({
    data: z.object({
        repository: z.object({
            pullRequest: z.object({
                reviewThreads: z.object({
                    nodes: z.array(threadSchema),
                    pageInfo: z.object({
                        hasNextPage: z.boolean(),
                        endCursor: z.string().nullable()
                    })
                })
            })
        })
    })
});

const countsSchema = z.object({
    data: z.object({
        repository: z.record(
            z
                .object({
                    reviewThreads: z.object({
                        nodes: z.array(threadSchema),
                        pageInfo: z.object({ hasPreviousPage: z.boolean() })
                    })
                })
                .nullable()
        )
    })
});

/** One answer per thread asked for; GitHub leaves null the ones it refused. */
const resolvedSchema = z.object({
    data: z.record(
        z.object({ thread: z.object({ isResolved: z.boolean() }).nullable() }).nullable()
    )
});

const THREAD_FIELDS = "id isResolved comments(first: 1) { nodes { author { login } } }";

type Graphql = (query: string, variables: Record<string, unknown>) => Promise<unknown>;

/** GitHub's GraphQL on one repository, or null without a token for it. */
async function repoGraphql(
    owner: string,
    name: string,
    access: "read" | "write"
): Promise<Graphql | null> {
    const token = await githubAppInstallationToken(owner, {
        repositories: [name],
        permissions: { pull_requests: access }
    });
    if (!token) return null;
    return async (query, variables) => {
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
}

/** A thread this app opened and nobody has resolved. GraphQL names a bot
 *  without the `[bot]` REST adds to it. */
const isOpenFinding = (thread: Thread, handle: string): boolean =>
    !thread.isResolved &&
    thread.comments.nodes[0]?.author?.login.toLowerCase().replace("[bot]", "") === handle;

/** The open findings of several pull requests of one repository, in one request.
 *  A pull request GitHub would not answer for is left out. */
async function openFindingsOf(
    repoFullName: string,
    numbers: readonly number[],
    handle: string
): Promise<Map<number, { count: number; more: boolean }>> {
    const counts = new Map<number, { count: number; more: boolean }>();
    const [owner, name] = repoFullName.split("/");
    if (!owner || !name || numbers.length === 0) return counts;
    try {
        const graphql = await repoGraphql(owner, name, "read");
        if (!graphql) return counts;
        const asked = numbers.map(
            (number) =>
                `p${Math.trunc(number)}: pullRequest(number: ${Math.trunc(number)}) ` +
                `{ reviewThreads(last: 100) { nodes { ${THREAD_FIELDS} } pageInfo { hasPreviousPage } } }`
        );
        const answer = countsSchema.parse(
            await graphql(
                `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${asked.join(" ")} } }`,
                { owner, name }
            )
        );
        for (const [alias, pull] of Object.entries(answer.data.repository)) {
            if (!pull) continue;
            counts.set(Number(alias.slice(1)), {
                count: pull.reviewThreads.nodes.filter((thread) => isOpenFinding(thread, handle))
                    .length,
                more: pull.reviewThreads.pageInfo.hasPreviousPage
            });
        }
    } catch {
        // The list still draws; the counts are left unknown.
    }
    return counts;
}

/**
 * Resolve every review thread this app opened on one pull request. Threads
 * people opened are theirs to resolve. Says how many of them were resolved, or
 * null when GitHub would not say or refused them all.
 */
export async function resolveReviewThreads(
    repoFullName: string,
    number: number
): Promise<{ resolved: number; total: number } | null> {
    const [owner, name] = repoFullName.split("/");
    const handle = (await githubAppHandle())?.toLowerCase();
    if (!owner || !name || !handle) return null;
    try {
        const graphql = await repoGraphql(owner, name, "write");
        if (!graphql) return null;
        const ours: Thread[] = [];
        let after: string | null = null;
        for (let page = 0; page < THREAD_PAGES_MOST; page += 1) {
            const listed: z.infer<typeof threadsSchema> = threadsSchema.parse(
                await graphql(
                    `query($owner: String!, $name: String!, $number: Int!, $after: String) {
                        repository(owner: $owner, name: $name) {
                            pullRequest(number: $number) {
                                reviewThreads(first: 100, after: $after) {
                                    nodes { ${THREAD_FIELDS} }
                                    pageInfo { hasNextPage endCursor }
                                }
                            }
                        }
                    }`,
                    { owner, name, number, after }
                )
            );
            const threads = listed.data.repository.pullRequest.reviewThreads;
            ours.push(...threads.nodes.filter((thread) => isOpenFinding(thread, handle)));
            if (!threads.pageInfo.hasNextPage) break;
            after = threads.pageInfo.endCursor;
        }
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

export async function githubRead(
    repoFullName: string,
    path: string,
    permission: "pull_requests" | "contents" = "pull_requests"
): Promise<unknown | null> {
    const [owner, name] = repoFullName.split("/");
    if (!owner || !name) return null;
    try {
        const token = await githubAppInstallationToken(owner, {
            repositories: [name],
            permissions: { [permission]: "read" }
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
    query: z.infer<typeof pullsQuerySchema>,
    /** The person's own GitHub logins, for "mine" and "to review". */
    logins: readonly string[] = []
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
                    `/pulls?state=${query.lifecycle === "open" ? "open" : "closed"}&sort=updated&direction=desc&per_page=${PULLS_PAGE_SIZE}&page=${page}`
                )
            );
        if (!listed.success) {
            unreachable.push(repo.repoFullName);
            continue;
        }
        found.push(
            ...listed.data
                .filter((pull) => inScope(pull, query.lifecycle, query.who, logins))
                .map((pull) => ({ repo, pull }))
        );
        if (listed.data.length === PULLS_PAGE_SIZE) {
            next = `${repo.repoFullName}#${page + 1}`;
            break;
        }
    }
    if (found.length === 0) return { rows: [], next, unreachable };

    const states = await runStates(
        found.map(({ repo, pull }) => ({ repoId: repo.id, number: pull.number }))
    );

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
            paused: repo.skippedPrs.includes(pull.number),
            openFindings: null,
            moreFindings: false
        };
    });
    const wanted = rows.filter((row) => matchesPull(row, query));
    await countFindings(wanted);
    return {
        rows: byAttention(
            query.findings ? wanted.filter((row) => (row.openFindings ?? 0) > 0) : wanted
        ),
        next,
        unreachable
    };
}

/** Whether a pull request GitHub listed is one the page asked for: a closed
 *  listing holds the merged ones too, and whose is decided by login. */
export function inScope(
    pull: Pick<Pull, "merged_at" | "user" | "requested_reviewers">,
    lifecycle: PullLifecycle,
    who: PullInvolvement,
    logins: readonly string[]
): boolean {
    if (lifecycle === "merged" && !pull.merged_at) return false;
    if (lifecycle === "closed" && pull.merged_at) return false;
    if (who === "anyone") return true;
    const mine = new Set(logins.map((login) => login.toLowerCase()));
    const isMine = (login: string | undefined) => Boolean(login && mine.has(login.toLowerCase()));
    return who === "mine"
        ? isMine(pull.user?.login)
        : pull.requested_reviewers.some((reviewer) => isMine(reviewer.login));
}

/** How much a pull request waits on the person: lower comes first. */
export function attentionOf(row: ReviewPull): number {
    if (row.paused || row.draft) return 6;
    if (row.run?.state === "failed") return 0;
    if (row.run?.state === "queued" || row.run?.state === "running") return 4;
    if ((row.openFindings ?? 0) > 0) return 1;
    if (row.reviewedSha === null) return 2;
    return row.reviewedSha === row.headSha ? 5 : 3;
}

/** The rows of a page, what needs the person first and the latest activity
 *  within each. Ordered a page at a time, since GitHub pages by activity. */
export function byAttention(rows: ReviewPull[]): ReviewPull[] {
    return [...rows].sort(
        (a, b) => attentionOf(a) - attentionOf(b) || b.updatedAt.localeCompare(a.updatedAt)
    );
}

/** Whether a row passes the search, the state and the author asked for. */
function matchesPull(row: ReviewPull, query: z.infer<typeof pullsQuerySchema>): boolean {
    const term = (query.query ?? "").toLowerCase();
    const haystack = `${row.title} ${row.repoFullName}#${row.number} ${row.author ?? ""}`;
    if (term && !haystack.toLowerCase().includes(term)) return false;
    const author = (query.author ?? "").toLowerCase();
    if (author && !(row.author ?? "").toLowerCase().includes(author)) return false;
    const reviewing = row.run?.state === "queued" || row.run?.state === "running";
    switch (query.state) {
        case "reviewed":
            return row.reviewedSha !== null;
        case "reviewing":
            return reviewing;
        case "failed":
            return row.run?.state === "failed";
        case "unreviewed":
            return row.reviewedSha === null && !reviewing;
        case "paused":
            return row.paused;
        default:
            return true;
    }
}

/** Fills the open findings of the rows that have been reviewed, one request per repository. */
async function countFindings(rows: ReviewPull[]): Promise<void> {
    const reviewed = rows.filter((row) => row.run || row.reviewedSha);
    if (reviewed.length === 0) return;
    const handle = (await githubAppHandle())?.toLowerCase();
    if (!handle) return;
    const byRepo = new Map<string, ReviewPull[]>();
    for (const row of reviewed)
        byRepo.set(row.repoFullName, [...(byRepo.get(row.repoFullName) ?? []), row]);
    await Promise.all(
        [...byRepo].map(async ([repo, held]) => {
            const counts = await openFindingsOf(
                repo,
                held.map((row) => row.number),
                handle
            );
            for (const row of held) {
                const found = counts.get(row.number);
                if (!found) continue;
                row.openFindings = found.count;
                row.moreFindings = found.more;
            }
        })
    );
}

/** How a run reads on the page. */
type RunStates = (repoId: string, number: number) => Pick<ReviewPull, "run" | "reviewedSha">;

interface RunRow {
    id: string;
    repoId: string;
    prNumber: number;
    state: string;
    error: string | null;
    failureKind: string | null;
    headSha: string | null;
}

/** The newest run of each asked pull request, or the newest review that posted,
 *  picked by the database: one index range per pull request, not its history. */
function newestRuns(
    repoIds: string[],
    numbers: number[],
    reviewedOnly: boolean
): Promise<RunRow[]> {
    // Only a review reviews a commit: a Task or Build run on the pull request
    // succeeds without having looked at it.
    return prisma.$queryRaw<RunRow[]>`
        SELECT r.* FROM unnest(${repoIds}::uuid[], ${numbers}::int[]) AS p("repo", "pr")
        CROSS JOIN LATERAL (
            SELECT "id", "repoId", "prNumber", "state", "error", "failureKind", "headSha"
            FROM "AgentRun"
            WHERE "repoId" = p."repo" AND "prNumber" = p."pr"
              AND (NOT ${reviewedOnly}::boolean OR ("state" = 'succeeded'
                  AND "mode" IN ('Review', 'IncrementalReview') AND "headSha" IS NOT NULL))
            ORDER BY "createdAt" DESC
            LIMIT 1
        ) r`;
}

/** The latest run, and the last commit reviewed, of each pull request asked. */
async function runStates(
    asked: ReadonlyArray<{ repoId: string; number: number }>
): Promise<RunStates> {
    const repoIds = asked.map((pull) => pull.repoId);
    const numbers = asked.map((pull) => pull.number);
    const [latest, reviewed] = await Promise.all([
        newestRuns(repoIds, numbers, false),
        newestRuns(repoIds, numbers, true)
    ]);
    const key = (repoId: string, number: number) => `${repoId}#${number}`;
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
    const states = await runStates(asked);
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
