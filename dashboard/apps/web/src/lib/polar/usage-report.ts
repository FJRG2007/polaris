/**
 * One person's Polar spend over a window, for the Usage page: tokens per day,
 * per model and per chat, and the cost worked out from the catalog's prices
 * where it has one. The layout follows the provider consoles (Anthropic's and
 * OpenAI's usage pages, OpenRouter's activity): a daily chart over a period,
 * then the same period split by model and by what spent it.
 *
 * Every read is bounded by the person and the window on the `[userId,
 * createdAt]` index, summed in the database; the chats are cut to the busiest.
 */

import { Prisma, prisma } from "@polaris/db";
import type { Payer } from "@/lib/polar/shared";
import type {
    PolarUsageDay,
    PolarUsageModel,
    PolarUsageRange,
    PolarUsageReport,
    PolarUsageTotals
} from "@/lib/polar/usage-report-shape";

export * from "@/lib/polar/usage-report-shape";

const RANGE_DAYS: Record<PolarUsageRange, number> = { "24h": 1, "7d": 7, "30d": 30, "90d": 90 };
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** The width of one bar of a range's chart: hours for the day, days otherwise. Pure. */
export function bucketMs(range: PolarUsageRange): number {
    return range === "24h" ? HOUR_MS : DAY_MS;
}
/** How many chats the report names; the rest are only in the totals. */
export const REPORT_CHATS = 20;

/** The most models the response-time table lists. */
export const REPORT_LATENCY_MODELS = 50;

interface LatencyRow {
    provider: string;
    model: string;
    timed: bigint | number;
    ttft50: number | null;
    ttft95: number | null;
    total50: number | null;
    total95: number | null;
}

const ms = (value: number | null) => (value === null ? null : Math.round(Number(value)));

interface DayRow {
    day: Date;
    answers: bigint | number;
    input: bigint | number | null;
    output: bigint | number | null;
    cost: number | null;
}

/** The window's buckets, oldest first, the last one the current one (UTC):
 *  whole days, or for "24h" the last twenty-four whole hours. Pure. */
export function windowDays(range: PolarUsageRange, now: Date): { from: number; to: number } {
    if (range === "24h") {
        const to = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS;
        return { from: to - 23 * HOUR_MS, to };
    }
    const to = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
    return { from: to - (RANGE_DAYS[range] - 1) * DAY_MS, to };
}

/** Per-bucket sums folded into every bucket of the window, a quiet one a
 *  zero. `step` is the bucket's width, a day unless said. Pure. */
export function foldDays(rows: readonly DayRow[], from: number, to: number, step = DAY_MS): PolarUsageDay[] {
    const days: PolarUsageDay[] = [];
    for (let t = from; t <= to; t += step)
        days.push({ t, answers: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 });
    for (const row of rows) {
        const day = days[Math.floor((row.day.getTime() - from) / step)];
        if (!day) continue;
        day.answers += Number(row.answers);
        day.inputTokens += Number(row.input ?? 0);
        day.outputTokens += Number(row.output ?? 0);
        day.costUsd += row.cost ?? 0;
    }
    return days;
}

const keyOf = (row: { provider: string; model: string; payer: string }) =>
    `${row.provider}\u0000${row.model}\u0000${row.payer}`;

export async function polarUsageReport(
    userId: string,
    range: PolarUsageRange,
    now = new Date()
): Promise<PolarUsageReport> {
    const { from, to } = windowDays(range, now);
    const where = { userId, createdAt: { gte: new Date(from) } };
    const [dayRows, models, unpriced, chats, latencyRows] = await Promise.all([
        // Two texts rather than one with the unit spliced in: the unit is a
        // literal of the query, never a value from the request.
        range === "24h"
            ? prisma.$queryRaw<DayRow[]>(Prisma.sql`
            SELECT date_trunc('hour', u."createdAt") AS day,
                   count(*) AS answers,
                   sum(u."inputTokens") AS input,
                   sum(u."outputTokens") AS output,
                   sum(u."costUsd") AS cost
            FROM "PolarUsage" u
            WHERE u."userId" = ${userId}::uuid AND u."createdAt" >= ${new Date(from)}
            GROUP BY 1
        `)
            : prisma.$queryRaw<DayRow[]>(Prisma.sql`
            SELECT date_trunc('day', u."createdAt") AS day,
                   count(*) AS answers,
                   sum(u."inputTokens") AS input,
                   sum(u."outputTokens") AS output,
                   sum(u."costUsd") AS cost
            FROM "PolarUsage" u
            WHERE u."userId" = ${userId}::uuid AND u."createdAt" >= ${new Date(from)}
            GROUP BY 1
        `),
        prisma.polarUsage.groupBy({
            by: ["provider", "model", "payer"],
            where,
            _count: { _all: true },
            _sum: { inputTokens: true, outputTokens: true, cachedTokens: true, costUsd: true }
        }),
        prisma.polarUsage.groupBy({
            by: ["provider", "model", "payer"],
            where: { ...where, costUsd: null },
            _count: { _all: true }
        }),
        prisma.polarUsage.groupBy({
            by: ["threadId"],
            where: { ...where, threadId: { not: null } },
            _count: { _all: true },
            _sum: { inputTokens: true, outputTokens: true, costUsd: true },
            orderBy: { _sum: { inputTokens: "desc" } },
            take: REPORT_CHATS
        }),
        // Percentiles over the answers themselves, in the database; null
        // first-token readings (an answer that wrote nothing) are skipped by
        // percentile_cont on their own.
        prisma.$queryRaw<LatencyRow[]>(Prisma.sql`
            SELECT u."provider" AS provider,
                   u."model" AS model,
                   count(*) AS timed,
                   percentile_cont(0.5) WITHIN GROUP (ORDER BY u."firstTokenMs") AS ttft50,
                   percentile_cont(0.95) WITHIN GROUP (ORDER BY u."firstTokenMs") AS ttft95,
                   percentile_cont(0.5) WITHIN GROUP (ORDER BY u."answerMs") AS total50,
                   percentile_cont(0.95) WITHIN GROUP (ORDER BY u."answerMs") AS total95
            FROM "PolarUsage" u
            WHERE u."userId" = ${userId}::uuid AND u."createdAt" >= ${new Date(from)}
              AND u."answerMs" IS NOT NULL
            GROUP BY 1, 2
            ORDER BY 3 DESC, 1, 2
            LIMIT ${REPORT_LATENCY_MODELS}
        `)
    ]);

    const ids = chats.flatMap((row) => (row.threadId ? [row.threadId] : []));
    const threads = ids.length
        ? await prisma.polarThread.findMany({
              where: { id: { in: ids }, userId },
              select: { id: true, title: true }
          })
        : [];
    const titles = new Map(threads.map((thread) => [thread.id, thread.title]));

    const missing = new Map(unpriced.map((row) => [keyOf(row), row._count._all]));
    const modelRows = models
        .map(
            (row): PolarUsageModel => ({
                provider: row.provider,
                model: row.model,
                payer: row.payer as Payer,
                answers: row._count._all,
                inputTokens: row._sum.inputTokens ?? 0,
                outputTokens: row._sum.outputTokens ?? 0,
                cachedTokens: row._sum.cachedTokens ?? 0,
                costUsd: row._sum.costUsd ?? 0,
                unpriced: missing.get(keyOf(row)) ?? 0
            })
        )
        .sort((a, b) => b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens));

    const totals: PolarUsageTotals = {
        answers: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        costUsd: 0,
        unpriced: 0
    };
    for (const row of modelRows) {
        totals.answers += row.answers;
        totals.inputTokens += row.inputTokens;
        totals.outputTokens += row.outputTokens;
        totals.cachedTokens += row.cachedTokens;
        totals.costUsd += row.costUsd;
        totals.unpriced += row.unpriced;
    }

    return {
        range,
        from,
        to,
        totals,
        days: foldDays(dayRows, from, to, bucketMs(range)),
        bucket: range === "24h" ? "hour" : "day",
        models: modelRows,
        latency: latencyRows.map((row) => ({
            provider: row.provider,
            model: row.model,
            timed: Number(row.timed),
            firstTokenP50: ms(row.ttft50),
            firstTokenP95: ms(row.ttft95),
            answerP50: ms(row.total50),
            answerP95: ms(row.total95)
        })),
        chats: chats.map((row) => ({
            threadId: row.threadId!,
            title: titles.get(row.threadId!) ?? null,
            answers: row._count._all,
            tokens: (row._sum.inputTokens ?? 0) + (row._sum.outputTokens ?? 0),
            costUsd: row._sum.costUsd ?? 0
        }))
    };
}
