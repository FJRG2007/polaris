/**
 * Company spending limits: checked before a call from per-period counters,
 * added to after it, never summed from the usage rows. The deployment's keys
 * count against every limit, an organization's against its own and the
 * deployment's. What a person's own keys and plans pay for does not count.
 * Server-only.
 */

import * as rules from "./rules";
import { prisma } from "@polaris/db";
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

/** The company key that pays for a call: an organization's, or the deployment's
 *  (`orgId` null). */
export interface CompanyPayer {
    orgId: string | null;
}

/** Who pays with this key, or null when it is the person's own. An
 *  organization's key reads as `own` with the organization that owns it. */
export const companyPayer = (key: { source: "own" | "instance"; orgId?: string | null }): CompanyPayer | null =>
    key.source === "instance" ? { orgId: null } : key.orgId ? { orgId: key.orgId } : null;

const counts = (limit: { orgId: string | null }, payer: CompanyPayer): boolean =>
    payer.orgId === null || limit.orgId === null || limit.orgId === payer.orgId;

export const reached = (
    states: readonly LimitState[],
    provider: string,
    model: string,
    payer: CompanyPayer | null
): LimitState | null =>
    payer === null
        ? null
        : (states.find(
              (state) =>
                  counts(state, payer) && rules.limitCovers(state, provider, model) && state.used >= state.amount
          ) ?? null);

/** Whether this person's call on this model, paid with this key, must wait. */
export async function companyLimitReached(
    userId: string,
    provider: string,
    model: string,
    key: Parameters<typeof companyPayer>[0]
): Promise<boolean> {
    const payer = companyPayer(key);
    return payer !== null && reached(await limitStates(userId), provider, model, payer) !== null;
}

/** Who paid, from what a usage row knows: the payer and the stored key. */
async function payerOf(call: { payer: "own" | "instance"; keyId?: string | null }): Promise<CompanyPayer | null> {
    if (call.payer === "instance") return { orgId: null };
    if (!call.keyId) return null;
    const row = await prisma.userModelKey.findUnique({ where: { id: call.keyId }, select: { orgId: true } });
    return row?.orgId ? { orgId: row.orgId } : null;
}

/**
 * Add one call to every counter it counts against. Each counter is made if
 * missing and then incremented in the database, so calls ending at once never
 * overwrite each other.
 */
export async function countSpend(
    userId: string,
    call: {
        provider: string;
        model: string;
        tokens: number;
        costUsd: number | null;
        payer: "own" | "instance";
        keyId?: string | null;
    },
    now: Date = new Date()
): Promise<void> {
    const covering = (await limitsFor(userId)).filter((limit) => rules.limitCovers(limit, call.provider, call.model));
    if (covering.length === 0) return;
    const payer = await payerOf(call);
    const limits = payer ? covering.filter((limit) => counts(limit, payer)) : [];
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
