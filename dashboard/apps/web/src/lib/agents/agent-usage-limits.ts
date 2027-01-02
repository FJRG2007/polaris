/**
 * How much agent work something may do, and whether it has already done it.
 *
 * Agent runs spend real money at a provider, and until now nothing bounded that:
 * one repository with a chatty automation could empty an account, and the first
 * anybody knew was the bill. So an administrator can set ceilings, and a
 * dispatch that would cross one is refused with the reason rather than started.
 *
 * Every rule that applies has to be satisfied, which means the most restrictive
 * one wins without anything having to rank them - there is no precedence to
 * learn and no order to get wrong.
 *
 * A rule on a role or a group is per member. A role is how an administrator sets
 * the same limit for forty people; a shared pot would instead mean one person's
 * Monday could stop everybody else's Tuesday, which nobody could see coming.
 */

import { prisma } from "@polaris/db";
import {
    LIMIT_PERIOD_LABELS,
    type LimitMetric,
    type LimitPeriod,
    type LimitSubject
} from "@polaris/core";

const PERIOD_MS: Record<LimitPeriod, number> = {
    day: 24 * 60 * 60 * 1000,
    week: 7 * 24 * 60 * 60 * 1000,
    month: 30 * 24 * 60 * 60 * 1000
};

/** Counted as a rolling window rather than from a calendar boundary: a calendar
 *  month lets a month's budget be spent twice across a month end. */
export function since(period: LimitPeriod, now = Date.now()): Date {
    return new Date(now - (PERIOD_MS[period] ?? PERIOD_MS.month));
}

/** Whether a rule on everyone, a person, a role or a group covers this person. */
export function appliesToPerson(
    rule: { subjectType: string; subjectId: string },
    userId: string,
    member: { roles: readonly string[]; groups: readonly string[] }
): boolean {
    const subject = rule.subjectType as LimitSubject;
    return (
        subject === "everyone" ||
        (subject === "user" && rule.subjectId === userId) ||
        (subject === "role" && member.roles.includes(rule.subjectId)) ||
        (subject === "group" && member.groups.includes(rule.subjectId))
    );
}

export interface UsageLimitView {
    id: string;
    subjectType: LimitSubject;
    subjectId: string;
    metric: LimitMetric;
    period: LimitPeriod;
    amount: number;
}

export async function listUsageLimits(): Promise<UsageLimitView[]> {
    const rows = await prisma.agentUsageLimit.findMany({
        orderBy: [{ subjectType: "asc" }, { subjectId: "asc" }]
    });
    return rows.map((row) => ({
        id: row.id,
        subjectType: row.subjectType as LimitSubject,
        subjectId: row.subjectId,
        metric: row.metric as LimitMetric,
        period: row.period as LimitPeriod,
        amount: row.amount
    }));
}

export async function saveUsageLimit(input: Omit<UsageLimitView, "id">): Promise<void> {
    // `everyone` carries no subject, and storing one would make two rules that
    // mean the same thing look different to the unique index.
    const subjectId = input.subjectType === "everyone" ? "" : input.subjectId;
    await prisma.agentUsageLimit.upsert({
        where: {
            subjectType_subjectId_metric_period: {
                subjectType: input.subjectType,
                subjectId,
                metric: input.metric,
                period: input.period
            }
        },
        create: { ...input, subjectId },
        update: { amount: input.amount }
    });
}

export async function deleteUsageLimit(id: string): Promise<void> {
    await prisma.agentUsageLimit.deleteMany({ where: { id } });
}

/** A refusal, in the words the run row will carry. */
export interface LimitVerdict {
    allowed: boolean;
    reason?: string;
    /** When every ceiling in the way has room again, in epoch ms. Absent when
     *  that cannot be told ahead: a token ceiling frees an unknown amount. */
    resetsAt?: number;
}

/**
 * Whether this run may start.
 *
 * Reads nothing when the deployment has set no rules, which is the common case
 * and the one that must stay free. Where there are rules, only the ones that
 * apply to this run are counted - a rule about another repository costs nothing
 * to skip.
 */
export async function checkUsageLimits(input: {
    ownerId: string;
    repoFullName: string;
    /** What is about to start. A session is held to the token rules only: a
     *  "runs" rule counts headless runs, and a session is not one. */
    kind?: "run" | "session";
}): Promise<LimitVerdict> {
    const rules = await prisma.agentUsageLimit.findMany();
    if (rules.length === 0) return { allowed: true };

    const owner = await roleAndGroupIds(input.ownerId);
    const org = (input.repoFullName.split("/")[0] ?? "").toLowerCase();

    let reason: string | undefined;
    // Null once one exceeded ceiling has no time that can be told.
    let resetsAt: number | null = 0;

    for (const rule of rules) {
        const subject = rule.subjectType as LimitSubject;
        const applies =
            appliesToPerson(rule, input.ownerId, owner) ||
            (subject === "repo" &&
                rule.subjectId.toLowerCase() === input.repoFullName.toLowerCase()) ||
            (subject === "org" && rule.subjectId.toLowerCase() === org);
        if (!applies) continue;
        if (input.kind === "session" && rule.metric === "runs") continue;

        // Counted over whatever the rule is ABOUT, which for a role or a group is
        // the one person it is being applied to - see the note at the top.
        const scope =
            subject === "repo"
                ? { repo: { repoFullName: rule.subjectId } }
                : subject === "org"
                  ? { repo: { repoFullName: { startsWith: `${rule.subjectId}/` } } }
                  : { repo: { ownerId: input.ownerId } };

        // Sessions count by who started them for a person rule: a session spends
        // its starter's account, whoever owns the repository.
        const sessionScope =
            subject === "repo" || subject === "org" ? scope : { startedById: input.ownerId };
        const used = await usageSince(
            scope,
            sessionScope,
            rule.metric as LimitMetric,
            since(rule.period as LimitPeriod)
        );
        if (used < rule.amount) continue;

        reason ??= describeRefusal({
            subject,
            subjectId: rule.subjectId,
            metric: rule.metric as LimitMetric,
            period: rule.period as LimitPeriod,
            amount: rule.amount,
            used
        });
        const freeAt: number | null =
            rule.metric === "runs" && rule.amount > 0
                ? await runFreedAt(scope, rule.period as LimitPeriod, used - rule.amount)
                : null;
        resetsAt = freeAt === null || resetsAt === null ? null : Math.max(resetsAt, freeAt);
        if (resetsAt === null) break;
    }
    if (reason === undefined) return { allowed: true };
    return { allowed: false, reason, ...(resetsAt ? { resetsAt } : {}) };
}

/**
 * Why this person's Code session may not start, or go on by itself, or null
 * while it may. A session is held to the token ceilings only.
 */
export async function sessionLimitRefusal(
    ownerId: string,
    repoId: string | null
): Promise<string | null> {
    const held = await prisma.agentUsageLimit.findFirst({
        where: { metric: "tokens" },
        select: { id: true }
    });
    if (!held) return null;
    const repo = repoId
        ? await prisma.agentRepo.findFirst({ where: { id: repoId }, select: { repoFullName: true } })
        : null;
    const verdict = await checkUsageLimits({
        ownerId,
        repoFullName: repo?.repoFullName ?? "",
        kind: "session"
    });
    return verdict.allowed ? null : (verdict.reason ?? null);
}

/** When a run ceiling has room again: when the run `over` places after the
 *  oldest one in its window leaves it. */
async function runFreedAt(
    scope: Record<string, unknown>,
    period: LimitPeriod,
    over: number
): Promise<number | null> {
    try {
        const from = since(period);
        const [run] = await prisma.agentRun.findMany({
            where: { ...scope, createdAt: { gte: from } },
            orderBy: { createdAt: "asc" },
            skip: over,
            take: 1,
            select: { createdAt: true }
        });
        return run ? run.createdAt.getTime() + (Date.now() - from.getTime()) : null;
    } catch {
        return null;
    }
}

/** What has been spent under this rule's scope in its window. */
async function usageSince(
    scope: Record<string, unknown>,
    sessionScope: Record<string, unknown>,
    metric: LimitMetric,
    from: Date
): Promise<number> {
    const where = { ...scope, createdAt: { gte: from } };
    if (metric === "runs") return await prisma.agentRun.count({ where });
    // Tokens are tokens whichever half spent them: a session's are read from
    // its transcript, a run's reported by the runtime.
    const [runs, sessions] = await Promise.all([
        prisma.agentRun.aggregate({ where, _sum: { tokensIn: true, tokensOut: true } }),
        prisma.agentSession.aggregate({
            where: { ...sessionScope, createdAt: { gte: from } },
            _sum: { tokensIn: true, tokensOut: true }
        })
    ]);
    return (
        (runs._sum.tokensIn ?? 0) +
        (runs._sum.tokensOut ?? 0) +
        (sessions._sum.tokensIn ?? 0) +
        (sessions._sum.tokensOut ?? 0)
    );
}

/** Which roles and groups this person is in, for matching rules against. */
export async function roleAndGroupIds(
    userId: string
): Promise<{ roles: string[]; groups: string[] }> {
    const [roles, groups] = await Promise.all([
        prisma.userRole.findMany({ where: { userId }, select: { roleId: true } }),
        prisma.groupMember.findMany({ where: { userId }, select: { groupId: true } })
    ]);
    return { roles: roles.map((row) => row.roleId), groups: groups.map((row) => row.groupId) };
}

/**
 * The refusal a person reads.
 *
 * It names the ceiling and what has been spent against it, because "you are over
 * a limit" with no numbers leaves somebody unable to tell a rule they should ask
 * to have raised from one they will be under again in an hour.
 */
function describeRefusal(input: {
    subject: LimitSubject;
    subjectId: string;
    metric: LimitMetric;
    period: LimitPeriod;
    amount: number;
    used: number;
}): string {
    const what = input.metric === "runs" ? "runs" : "tokens";
    const whose =
        input.subject === "repo"
            ? "This repository"
            : input.subject === "org"
              ? `Repositories under ${input.subjectId}`
              : "This account";
    return `${whose} has used ${input.used} of the ${input.amount} ${what} allowed in ${LIMIT_PERIOD_LABELS[input.period]}. An administrator sets these under Admin > Agents.`;
}
