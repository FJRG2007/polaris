/**
 * The gateway's breakdowns of a usage period - per provider, per key, success
 * rate, cache hits, mean answer time - for one person's Usage page, and the
 * same report across every account for an administrator.
 *
 * Failures come from the router's own record of every step it took
 * (`router/outcomes.ts`): each refused step is one failure for the provider
 * that refused, a call that failed on every step included. A period recorded
 * before that record existed has no steps in it, and is read the older way:
 * a usage row whose `fellBackFrom` is set is an answer that stood in for a
 * refusal - one failed call to the provider it names - and a call that failed
 * on every step is not counted. Either way attempts are answers plus failures.
 *
 * Every read is a grouped query on `[userId, createdAt]` (or `createdAt` for
 * the deployment's report), each bounded by a `take`; names are read once per
 * list, by id, and a person only ever sees the names of their own keys and
 * the deployment's.
 *
 * Server-only.
 */

import { Prisma, prisma } from "@polaris/db";
import type { Payer } from "@/lib/polar/shared";
import { bucketMs, foldDays, windowDays } from "@/lib/polar/usage-report";
import { routeOutcomes, type ModelOutcomes } from "@/lib/polar/router/outcomes";
import type {
    PolarUsageInsights,
    PolarUsageKeySlice,
    PolarUsageModel,
    PolarUsagePerson,
    PolarUsageProviderSlice,
    PolarUsageRange,
    PolarUsageReport,
    PolarUsageTotals
} from "@/lib/polar/usage-report-shape";

/** Most providers and keys a breakdown lists; the rest are in the totals. */
export const INSIGHT_ROWS = 50;
/** Most refusal sources read; each is one `provider/model`. */
const FAILURE_SOURCES = 500;
/** Most people the deployment's report names. */
export const REPORT_PEOPLE = 20;

interface Sums {
    _count: { _all: number };
    _sum: {
        inputTokens: number | null;
        outputTokens: number | null;
        cachedTokens?: number | null;
        costUsd: number | null;
    };
    _avg?: { answerMs: number | null };
}

const sliceOf = (row: Sums) => ({
    answers: row._count._all,
    inputTokens: row._sum.inputTokens ?? 0,
    outputTokens: row._sum.outputTokens ?? 0,
    cachedTokens: row._sum.cachedTokens ?? 0,
    costUsd: row._sum.costUsd ?? 0,
    avgAnswerMs:
        row._avg?.answerMs === null || row._avg?.answerMs === undefined
            ? null
            : Math.round(row._avg.answerMs)
});

/** A share as a rate, or null with nothing to divide. Pure. */
export function rate(answers: number, failures: number): number | null {
    const attempts = answers + failures;
    return attempts > 0 ? answers / attempts : null;
}

/** The refusals per provider, from `fellBackFrom` ("provider/model") counts.
 *  Pure. */
export function failuresByProvider(
    rows: ReadonlyArray<{ from: string | null; count: number }>
): Map<string, number> {
    const found = new Map<string, number>();
    for (const row of rows) {
        if (!row.from) continue;
        const provider = row.from.split("/")[0] ?? "";
        if (!provider) continue;
        found.set(provider, (found.get(provider) ?? 0) + row.count);
    }
    return found;
}

/** The refused steps per provider, from the router's record. Pure. */
export function outcomeFailuresByProvider(
    outcomes: readonly Pick<ModelOutcomes, "provider" | "failures">[]
): Map<string, number> {
    const found = new Map<string, number>();
    for (const outcome of outcomes) {
        if (outcome.failures <= 0) continue;
        found.set(outcome.provider, (found.get(outcome.provider) ?? 0) + outcome.failures);
    }
    return found;
}

/** The provider slices, busiest first, with their failures. Pure. */
export function providerSlices(
    rows: ReadonlyArray<Sums & { provider: string }>,
    failures: ReadonlyMap<string, number>
): PolarUsageProviderSlice[] {
    const seen = new Set<string>();
    const slices = rows.map((row) => {
        seen.add(row.provider);
        const slice = sliceOf(row);
        const failed = failures.get(row.provider) ?? 0;
        return {
            provider: row.provider,
            ...slice,
            failures: failed,
            successRate: rate(slice.answers, failed)
        };
    });
    // A provider that only ever refused in the period still belongs on the list.
    for (const [provider, failed] of failures) {
        if (seen.has(provider)) continue;
        slices.push({
            provider,
            answers: 0,
            inputTokens: 0,
            outputTokens: 0,
            cachedTokens: 0,
            costUsd: 0,
            avgAnswerMs: null,
            failures: failed,
            successRate: 0
        });
    }
    return slices
        .sort(
            (a, b) =>
                b.answers + b.failures - (a.answers + a.failures) ||
                a.provider.localeCompare(b.provider)
        )
        .slice(0, INSIGHT_ROWS);
}

/**
 * The breakdowns of one window. `who` is the person, or null for every
 * account (the deployment's report, administrators only).
 */
export async function usageInsights(
    who: string | null,
    range: PolarUsageRange,
    now = new Date()
): Promise<PolarUsageInsights> {
    const { from } = windowDays(range, now);
    const since = new Date(from);
    const where = who ? { userId: who, createdAt: { gte: since } } : { createdAt: { gte: since } };
    const [byProvider, byKey, refusals, steps, cacheHits, overall, people] = await Promise.all([
        prisma.polarUsage.groupBy({
            by: ["provider"],
            where,
            _count: { _all: true },
            _sum: { inputTokens: true, outputTokens: true, cachedTokens: true, costUsd: true },
            _avg: { answerMs: true },
            orderBy: { _count: { provider: "desc" } },
            take: INSIGHT_ROWS
        }),
        prisma.polarUsage.groupBy({
            by: ["keyId", "provider"],
            where: { ...where, keyId: { not: null } },
            _count: { _all: true },
            _sum: { inputTokens: true, outputTokens: true, cachedTokens: true, costUsd: true },
            _avg: { answerMs: true },
            orderBy: { _count: { keyId: "desc" } },
            take: INSIGHT_ROWS
        }),
        prisma.polarUsage.groupBy({
            by: ["fellBackFrom"],
            where: { ...where, fellBackFrom: { not: null } },
            _count: { _all: true },
            orderBy: { _count: { fellBackFrom: "desc" } },
            take: FAILURE_SOURCES
        }),
        // A record that cannot be read leaves the older reading standing.
        routeOutcomes({ scope: who ? { userId: who } : { deployment: true }, since }).catch(
            (error: unknown) => {
                console.error(
                    "polar: route outcomes not read",
                    error instanceof Error ? error.message : error
                );
                return [] as ModelOutcomes[];
            }
        ),
        prisma.polarUsage.count({ where: { ...where, cached: true } }),
        prisma.polarUsage.aggregate({ where, _count: { _all: true }, _avg: { answerMs: true } }),
        who
            ? Promise.resolve(null)
            : prisma.polarUsage.groupBy({
                  by: ["userId"],
                  where,
                  _count: { _all: true },
                  _sum: { inputTokens: true, outputTokens: true, costUsd: true },
                  orderBy: { _count: { userId: "desc" } },
                  take: REPORT_PEOPLE
              })
    ]);

    const failures = steps.length
        ? outcomeFailuresByProvider(steps)
        : failuresByProvider(
              refusals.map((row) => ({ from: row.fellBackFrom, count: row._count._all }))
          );
    const failed = [...failures.values()].reduce((sum, count) => sum + count, 0);
    const answers = overall._count._all;

    const keyIds = byKey.flatMap((row) => (row.keyId ? [row.keyId] : []));
    const keyRows = keyIds.length
        ? await prisma.userModelKey.findMany({
              where: { id: { in: keyIds } },
              select: { id: true, name: true, userId: true, orgId: true },
              take: keyIds.length
          })
        : [];
    const keys = new Map(keyRows.map((row) => [row.id, row]));
    const keySlices: PolarUsageKeySlice[] = byKey.flatMap((row) => {
        if (!row.keyId) return [];
        const stored = keys.get(row.keyId);
        const owner: PolarUsageKeySlice["owner"] = !stored
            ? who
                ? "own"
                : "other"
            : stored.userId === null && stored.orgId === null
              ? "instance"
              : stored.orgId === null && stored.userId === who
                ? "own"
                : "other";
        // A person sees their own keys' names and the deployment's; on the
        // deployment's report, another person's key is never named.
        const named = stored && (owner === "instance" || (who !== null && owner === "own"));
        return [
            {
                keyId: row.keyId,
                provider: row.provider,
                name: named ? stored.name : null,
                owner,
                ...sliceOf(row)
            }
        ];
    });

    let peopleRows: PolarUsagePerson[] | undefined;
    if (people) {
        const ids = people.map((row) => row.userId);
        const users = ids.length
            ? await prisma.user.findMany({
                  where: { id: { in: ids } },
                  select: { id: true, name: true },
                  take: ids.length
              })
            : [];
        const names = new Map(users.map((user) => [user.id, user.name]));
        peopleRows = people.map((row) => ({
            userId: row.userId,
            name: names.get(row.userId) ?? null,
            answers: row._count._all,
            tokens: (row._sum.inputTokens ?? 0) + (row._sum.outputTokens ?? 0),
            costUsd: row._sum.costUsd ?? 0
        }));
    }

    return {
        attempts: answers + failed,
        failures: failed,
        successRate: rate(answers, failed),
        cacheHits,
        avgAnswerMs: overall._avg.answerMs === null ? null : Math.round(overall._avg.answerMs),
        providers: providerSlices(byProvider, failures),
        keys: keySlices,
        ...(peopleRows ? { people: peopleRows } : {})
    };
}

interface DayRow {
    day: Date;
    answers: bigint | number;
    input: bigint | number | null;
    output: bigint | number | null;
    cost: number | null;
}

/** The most model rows the deployment's report lists. */
const DEPLOYMENT_MODELS = 200;

/**
 * Polar's usage across every account over a window, for administrators: the
 * same totals, buckets and models as a person's report, no chats (those are
 * each person's own), and the breakdowns with who spent the most.
 */
export async function deploymentUsageReport(
    range: PolarUsageRange,
    now = new Date()
): Promise<PolarUsageReport> {
    const { from, to } = windowDays(range, now);
    const since = new Date(from);
    const [dayRows, models, unpriced, insights, whole, unpricedAll] = await Promise.all([
        range === "24h"
            ? prisma.$queryRaw<DayRow[]>(Prisma.sql`
            SELECT date_trunc('hour', u."createdAt") AS day, count(*) AS answers,
                   sum(u."inputTokens") AS input, sum(u."outputTokens") AS output, sum(u."costUsd") AS cost
            FROM "PolarUsage" u WHERE u."createdAt" >= ${since} GROUP BY 1
        `)
            : prisma.$queryRaw<DayRow[]>(Prisma.sql`
            SELECT date_trunc('day', u."createdAt") AS day, count(*) AS answers,
                   sum(u."inputTokens") AS input, sum(u."outputTokens") AS output, sum(u."costUsd") AS cost
            FROM "PolarUsage" u WHERE u."createdAt" >= ${since} GROUP BY 1
        `),
        prisma.polarUsage.groupBy({
            by: ["provider", "model", "payer"],
            where: { createdAt: { gte: since } },
            _count: { _all: true },
            _sum: { inputTokens: true, outputTokens: true, cachedTokens: true, costUsd: true },
            orderBy: { _count: { model: "desc" } },
            take: DEPLOYMENT_MODELS
        }),
        prisma.polarUsage.groupBy({
            by: ["provider", "model", "payer"],
            where: { createdAt: { gte: since }, costUsd: null },
            _count: { _all: true },
            orderBy: { _count: { model: "desc" } },
            take: DEPLOYMENT_MODELS
        }),
        usageInsights(null, range, now),
        prisma.polarUsage.aggregate({
            where: { createdAt: { gte: since } },
            _count: { _all: true },
            _sum: { inputTokens: true, outputTokens: true, cachedTokens: true, costUsd: true }
        }),
        prisma.polarUsage.count({ where: { createdAt: { gte: since }, costUsd: null } })
    ]);
    const key = (row: { provider: string; model: string; payer: string }) =>
        `${row.provider}\u0000${row.model}\u0000${row.payer}`;
    const missing = new Map(unpriced.map((row) => [key(row), row._count._all]));
    const modelRows: PolarUsageModel[] = models
        .map((row) => ({
            provider: row.provider,
            model: row.model,
            payer: row.payer as Payer,
            answers: row._count._all,
            inputTokens: row._sum.inputTokens ?? 0,
            outputTokens: row._sum.outputTokens ?? 0,
            cachedTokens: row._sum.cachedTokens ?? 0,
            costUsd: row._sum.costUsd ?? 0,
            unpriced: missing.get(key(row)) ?? 0
        }))
        .sort((a, b) => b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens));
    // The totals are the whole window's, not the listed models' sum: the list
    // is cut to the busiest.
    const totals: PolarUsageTotals = {
        answers: whole._count._all,
        inputTokens: whole._sum.inputTokens ?? 0,
        outputTokens: whole._sum.outputTokens ?? 0,
        cachedTokens: whole._sum.cachedTokens ?? 0,
        costUsd: whole._sum.costUsd ?? 0,
        unpriced: unpricedAll
    };
    return {
        range,
        from,
        to,
        totals,
        days: foldDays(dayRows, from, to, bucketMs(range)),
        bucket: range === "24h" ? "hour" : "day",
        models: modelRows,
        chats: [],
        latency: [],
        insights
    };
}
