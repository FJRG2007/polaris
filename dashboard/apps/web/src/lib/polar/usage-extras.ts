/**
 * What the usage report compares and groups by beyond its own figures: the
 * period before, and where the work was - Polar projects (chats) and
 * repositories (Code sessions). Bounded by the person and the window.
 *
 * Server-only.
 */

import { Prisma, prisma } from "@polaris/db";
import { windowDays } from "@/lib/polar/usage-report";
import type {
    PolarUsageExtras,
    PolarUsagePlace,
    PolarUsageRange
} from "@/lib/polar/usage-report-shape";

/** The most projects, and the most repositories, listed. */
const PLACES = 50;

interface PlaceRow {
    id: string | null;
    name: string | null;
    answers: bigint | number;
    input: bigint | number | null;
    output: bigint | number | null;
    cost: number | null;
}

export async function polarUsageExtras(
    userId: string,
    range: PolarUsageRange,
    now = new Date()
): Promise<PolarUsageExtras> {
    const { from } = windowDays(range, now);
    // The same length of time, ending where the period starts.
    const before = from - (now.getTime() - from);
    const since = new Date(from);
    const [previous, projects, repos] = await Promise.all([
        prisma.polarUsage.aggregate({
            where: { userId, createdAt: { gte: new Date(before), lt: since } },
            _count: { _all: true },
            _sum: { inputTokens: true, outputTokens: true, cachedTokens: true, costUsd: true }
        }),
        prisma.$queryRaw<PlaceRow[]>(Prisma.sql`
            SELECT p."id"::text AS id, p."name" AS name, count(*) AS answers,
                   sum(u."inputTokens") AS input, sum(u."outputTokens") AS output, sum(u."costUsd") AS cost
            FROM "PolarUsage" u
            LEFT JOIN "PolarThread" t ON t."id" = u."threadId" AND t."userId" = u."userId"
            LEFT JOIN "PolarProject" p ON p."id" = t."projectId"
            WHERE u."userId" = ${userId}::uuid AND u."createdAt" >= ${since}
            GROUP BY 1, 2
            ORDER BY 3 DESC
            LIMIT ${PLACES}
        `),
        prisma.agentSession.groupBy({
            by: ["repoId"],
            where: { startedById: userId, createdAt: { gte: since } },
            _count: { _all: true },
            _sum: { tokensIn: true, tokensOut: true, costUsd: true },
            orderBy: { _sum: { tokensIn: "desc" } },
            take: PLACES
        })
    ]);
    const repoIds = repos.flatMap((row) => (row.repoId ? [row.repoId] : []));
    const found = repoIds.length
        ? await prisma.agentRepo.findMany({
              where: { id: { in: repoIds } },
              select: { id: true, repoFullName: true }
          })
        : [];
    const names = new Map(found.map((repo) => [repo.id, repo.repoFullName]));
    const places: PolarUsagePlace[] = [
        ...projects.map((row) => ({
            id: `project:${row.id ?? ""}`,
            kind: "project" as const,
            name: row.name,
            answers: Number(row.answers),
            inputTokens: Number(row.input ?? 0),
            outputTokens: Number(row.output ?? 0),
            costUsd: row.cost ?? 0
        })),
        ...repos.map((row) => ({
            id: `repository:${row.repoId ?? ""}`,
            kind: "repository" as const,
            name: row.repoId ? (names.get(row.repoId) ?? null) : null,
            answers: row._count._all,
            inputTokens: row._sum.tokensIn ?? 0,
            outputTokens: row._sum.tokensOut ?? 0,
            costUsd: row._sum.costUsd ?? 0
        }))
    ];
    return {
        previous: {
            answers: previous._count._all,
            inputTokens: previous._sum.inputTokens ?? 0,
            outputTokens: previous._sum.outputTokens ?? 0,
            cachedTokens: previous._sum.cachedTokens ?? 0,
            costUsd: previous._sum.costUsd ?? 0
        },
        places
    };
}
