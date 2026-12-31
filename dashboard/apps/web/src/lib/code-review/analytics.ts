/**
 * How reviewing went over a period: reviews run, findings by severity, how many
 * were fixed or dismissed, and how long a first review took. Server-only, with
 * every read scoped to the owner and bounded.
 */

import { prisma } from "@polaris/db";
import { findings } from "@/lib/code-review/review-db";
import { REVIEW_MODES } from "@/lib/code-review/review-rule";
import { polarScope, type PolarOrg } from "@/lib/polar/shelf";
import { SEVERITIES } from "@/lib/code-review/gitlab-findings";

export const PERIODS = [7, 30, 90] as const;
export type Period = (typeof PERIODS)[number];

export const periodOf = (value: unknown): Period =>
    PERIODS.find((days) => String(days) === value) ?? 30;

/** The most first reviews the time to one is measured over. */
const SAMPLE = 500;

export interface ReviewAnalytics {
    reviews: number;
    bySeverity: Array<{ severity: (typeof SEVERITIES)[number] | "other"; count: number }>;
    fixed: number;
    dismissed: number;
    open: number;
    /** Median seconds from asking for a pull request's first review to it. */
    firstReviewSeconds: number | null;
}

export function median(values: readonly number[]): number | null {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export async function reviewAnalytics(
    ownerId: string,
    org: PolarOrg,
    days: Period
): Promise<ReviewAnalytics | null> {
    const scope = polarScope(org);
    if (!scope) return null;
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const github = {
        createdAt: { gte: since },
        prNumber: { not: null },
        state: "succeeded",
        repo: { ownerId, ...scope },
        OR: [
            { mode: { in: [...REVIEW_MODES] } },
            { mode: null, trigger: { in: ["pr.opened", "pr.updated"] } }
        ]
    };
    const where = { ownerId, createdAt: { gte: since } };
    const [githubCount, gitlabCount, severities, states, firsts] = await Promise.all([
        prisma.agentRun.count({ where: github }),
        prisma.gitlabReviewRun.count({
            where: { createdAt: { gte: since }, state: "succeeded", repo: { ownerId } }
        }),
        findings().groupBy({ by: ["severity"], where, _count: { _all: true } }),
        findings().groupBy({ by: ["state"], where, _count: { _all: true } }),
        // The earliest successful review of each pull request.
        prisma.agentRun.findMany({
            where: github,
            distinct: ["repoId", "prNumber"],
            orderBy: [{ repoId: "asc" }, { prNumber: "asc" }, { createdAt: "asc" }],
            select: { createdAt: true, finishedAt: true },
            take: SAMPLE
        })
    ]);
    const count = (key: string, value: string | null) =>
        (key === "state" ? states : severities).find((group) => group[key] === value)?._count
            ._all ?? 0;
    const named = SEVERITIES.map((severity) => ({
        severity,
        count: count("severity", severity)
    }));
    const total = severities.reduce((sum, group) => sum + group._count._all, 0);
    const other = total - named.reduce((sum, row) => sum + row.count, 0);
    return {
        reviews: githubCount + gitlabCount,
        bySeverity: [
            ...named,
            ...(other > 0 ? [{ severity: "other" as const, count: other }] : [])
        ],
        fixed: count("state", "fixed"),
        dismissed: count("state", "dismissed"),
        open: count("state", "open"),
        firstReviewSeconds: median(
            firsts.flatMap((run) =>
                run.finishedAt
                    ? [(run.finishedAt.getTime() - run.createdAt.getTime()) / 1000]
                    : []
            )
        )
    };
}
