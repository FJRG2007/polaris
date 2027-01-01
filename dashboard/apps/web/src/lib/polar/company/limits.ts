/**
 * Company spending limits: checked before a call from per-period counters,
 * added to after it, never summed from the usage rows. What a person's own keys
 * and plans pay for does not count. Server-only.
 */

import * as rules from "./rules";
import { companyDb, type CounterRow } from "./db";
import { addressedTo, membershipOf } from "./load";

export type HeldLimit = rules.Limit & { orgId: string | null };

/** The limit rows that hold this person. */
export async function limitsFor(userId: string): Promise<HeldLimit[]> {
    const db = companyDb();
    // As in `load.ts`: no table, no limit ever set.
    if (!db.polarSpendLimit) return [];
    const any = await db.polarSpendLimit.findMany({ select: { id: true }, take: 1 });
    if (any.length === 0) return [];
    const member = await membershipOf(userId);
    const rows = await db.polarSpendLimit.findMany({
        where: { OR: [...addressedTo(member), { scopeType: "user", scopeId: userId }] },
        take: 1000
    });
    return rules.applicableLimits(rows as unknown as HeldLimit[]);
}

/** Whose counter a limit adds to: one pool for an organization, else each person's. */
export const counterOwner = (limit: Pick<rules.Limit, "scopeType">, userId: string): string =>
    limit.scopeType === "org" ? rules.NOBODY_ID : userId;

export interface LimitState {
    id: string;
    scopeType: rules.LimitScopeType;
    orgId: string | null;
    provider: string;
    model: string;
    metric: rules.Metric;
    period: rules.Period;
    /** The amount, with anything approved on top for this period. */
    amount: number;
    used: number;
    /** Tokens with no known price, which a money limit could not count. */
    unpriced: number;
}

/** Where this person stands on every limit that holds them. */
export async function limitStates(userId: string, now: Date = new Date()): Promise<LimitState[]> {
    const limits = await limitsFor(userId);
    if (limits.length === 0) return [];
    const counters = await companyDb().polarSpendCounter.findMany({
        where: {
            OR: limits.map((limit) => ({
                limitId: limit.id,
                userId: counterOwner(limit, userId),
                periodStart: rules.periodStart(limit.period, now)
            }))
        }
    });
    const byLimit = new Map<string, CounterRow>(counters.map((row) => [row.limitId, row]));
    return limits.map((limit) => {
        const counter = byLimit.get(limit.id);
        return {
            id: limit.id,
            scopeType: limit.scopeType,
            orgId: limit.orgId,
            provider: limit.provider,
            model: limit.model,
            metric: limit.metric,
            period: limit.period,
            amount: limit.amount + (counter?.raised ?? 0),
            used: counter?.used ?? 0,
            unpriced: counter?.unpriced ?? 0
        };
    });
}

export const reached = (states: readonly LimitState[], provider: string, model: string): LimitState | null =>
    states.find((state) => rules.limitCovers(state, provider, model) && state.used >= state.amount) ?? null;

/** Whether this person's company-paid call on this model must wait. */
export async function companyLimitReached(userId: string, provider: string, model: string): Promise<boolean> {
    return reached(await limitStates(userId), provider, model) !== null;
}

/**
 * Add one call to every counter it counts against. Each counter is made if
 * missing and then incremented in the database, so calls ending at once never
 * overwrite each other.
 */
export async function countSpend(
    userId: string,
    call: { provider: string; model: string; tokens: number; costUsd: number | null },
    now: Date = new Date()
): Promise<void> {
    const limits = (await limitsFor(userId)).filter((limit) => rules.limitCovers(limit, call.provider, call.model));
    if (limits.length === 0) return;
    const db = companyDb();
    const keys = limits.map((limit) => ({
        limit,
        key: {
            limitId: limit.id,
            userId: counterOwner(limit, userId),
            periodStart: rules.periodStart(limit.period, now)
        }
    }));
    await db.polarSpendCounter.createMany({ data: keys.map((entry) => entry.key), skipDuplicates: true });
    await Promise.all(
        keys.map(({ limit, key }) =>
            db.polarSpendCounter.updateMany({
                where: key,
                data: {
                    used: { increment: limit.metric === "tokens" ? call.tokens : (call.costUsd ?? 0) },
                    ...(limit.metric === "usd" && call.costUsd === null ? { unpriced: { increment: call.tokens } } : {})
                }
            })
        )
    );
}
