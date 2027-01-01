/**
 * Search over the Code sessions somebody started: the title, the repository and
 * the text of the conversation - what they asked, what the agent answered and
 * what its tools returned.
 *
 * Bounded on the server: the scope is the person's own sessions, read through the
 * `startedById, createdAt` index, newest first, one page at a time. Message text
 * has a trigram index where the database offers `pg_trgm`, and one search may
 * read for a bounded time only, at any size.
 */

import { z } from "zod";
import { prisma, type Prisma } from "@polaris/db";
import { searchTextSchema } from "@/lib/polar/shared";

/** Sessions per page of results. */
export const SESSION_SEARCH_PAGE = 20;

export const sessionSearchQuery = z
    .object({
        q: searchTextSchema,
        page: z.coerce.number().int().min(0).max(50).default(0)
    })
    .strict();

/** Longest one search may read for, the same as the search over chats. */
const SEARCH_TIMEOUT_MS = 5000;

/** One session as a result lists it. */
export interface SessionSearchHit {
    readonly id: string;
    readonly title: string;
    readonly repoFullName: string | null;
    readonly state: string;
    readonly createdAt: string;
}

/** Which of the person's sessions match. Pure, so the scope is asserted in a test. */
export function sessionSearchWhere(
    userId: string,
    text: string,
    /** One workspace shelf's sessions: an organization's, or null for the personal one. */
    orgId?: string | null
): Prisma.AgentSessionWhereInput {
    const contains = { contains: text, mode: "insensitive" as const };
    return {
        startedById: userId,
        ...(orgId !== undefined ? { orgId } : {}),
        polarHiddenAt: null,
        OR: [
            { title: contains },
            { repo: { repoFullName: contains } },
            { messages: { some: { kind: { in: ["text", "tool", "result"] }, body: contains } } }
        ]
    };
}

export async function searchSessions(
    userId: string,
    text: string,
    page: number,
    orgId?: string | null
): Promise<{ results: SessionSearchHit[]; more: boolean }> {
    // One transaction, so the limit holds for the read that follows it.
    const [, rows] = await prisma.$transaction([
        prisma.$queryRaw`SELECT set_config('statement_timeout', ${String(SEARCH_TIMEOUT_MS)}, true)`,
        prisma.agentSession.findMany({
            where: sessionSearchWhere(userId, text, orgId),
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            skip: page * SESSION_SEARCH_PAGE,
            // One more than a page, to know whether there is another.
            take: SESSION_SEARCH_PAGE + 1,
            select: {
                id: true,
                title: true,
                state: true,
                createdAt: true,
                repo: { select: { repoFullName: true } }
            }
        })
    ]);
    return {
        results: rows.slice(0, SESSION_SEARCH_PAGE).map((row) => ({
            id: row.id,
            title: row.title,
            repoFullName: row.repo?.repoFullName ?? null,
            state: row.state,
            createdAt: row.createdAt.toISOString()
        })),
        more: rows.length > SESSION_SEARCH_PAGE
    };
}
