/**
 * Where each owner's key distribution strategy is kept (`ModelKeyStrategy`),
 * and the ordering a chat's credentials get from it.
 *
 * Read on every chat, so read cheaply: one indexed query per owner, kept for a
 * few seconds in a bounded map, and none at all for an owner who never chose
 * anything but the default (their empty answer is kept the same way). A write
 * forgets the owner's entry in this process; another process sees it within
 * the same few seconds.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { ownerData, ownerTag, ownerWhere, type KeyOwner } from "@/lib/agents/key-owner";
import { keySpend } from "@/lib/polar/router/limits";
import {
    DEFAULT_KEY_STRATEGY,
    distribute,
    keyStrategyOf,
    nextTurn,
    type Distributable,
    type KeyStrategy
} from "@/lib/polar/router/distribution";

/** Most providers one owner can have a strategy for; far past any real list. */
const STRATEGIES_READ = 500;

/** How long an owner's strategies are trusted. */
export const STRATEGY_TTL_MS = 10_000;

/** Most owners whose strategies are held at once. */
export const STRATEGY_OWNERS_MOST = 10_000;

const held = new Map<string, { at: number; strategies: Map<string, KeyStrategy> }>();

const ownerKey = (owner: KeyOwner) => ownerTag(owner);

/** Every strategy this owner set, by provider. A provider absent from the map
 *  is on the default. */
export async function keyStrategies(
    owner: KeyOwner,
    now = Date.now()
): Promise<Map<string, KeyStrategy>> {
    const key = ownerKey(owner);
    const known = held.get(key);
    if (known && now - known.at < STRATEGY_TTL_MS) return known.strategies;
    const rows = await prisma.modelKeyStrategy.findMany({
        where: ownerWhere(owner),
        select: { provider: true, strategy: true },
        take: STRATEGIES_READ
    });
    const strategies = new Map(
        rows.map((row) => [row.provider, keyStrategyOf(row.strategy)] as const)
    );
    held.delete(key);
    held.set(key, { at: now, strategies });
    while (held.size > STRATEGY_OWNERS_MOST) {
        const oldest = held.keys().next().value;
        if (oldest === undefined) break;
        held.delete(oldest);
    }
    return strategies;
}

/** One provider's strategy for this owner. A store that cannot be read is the
 *  default: a chat must never fail over how its keys are ordered. */
export async function keyStrategyFor(owner: KeyOwner, provider: string): Promise<KeyStrategy> {
    try {
        return (await keyStrategies(owner)).get(provider) ?? DEFAULT_KEY_STRATEGY;
    } catch {
        return DEFAULT_KEY_STRATEGY;
    }
}

/**
 * Set one provider's strategy for this owner. The default is stored as no row
 * at all, so the table only holds the choices somebody made. Every write names
 * its owner: an account can only ever change its own row, and the
 * deployment's row is the one with no owner.
 */
export async function setKeyStrategy(
    owner: KeyOwner,
    provider: string,
    strategy: KeyStrategy
): Promise<void> {
    held.delete(ownerKey(owner));
    if (strategy === DEFAULT_KEY_STRATEGY) {
        await prisma.modelKeyStrategy.deleteMany({ where: { ...ownerWhere(owner), provider } });
        return;
    }
    const updated = await prisma.modelKeyStrategy.updateMany({
        where: { ...ownerWhere(owner), provider },
        data: { strategy }
    });
    if (updated.count > 0) return;
    try {
        await prisma.modelKeyStrategy.create({ data: { ...ownerData(owner), provider, strategy } });
    } catch (caught) {
        // Another request created the row between the two writes: the unique
        // index refused this one, and the update now finds it.
        if ((caught as { code?: string })?.code !== "P2002") throw caught;
        await prisma.modelKeyStrategy.updateMany({
            where: { ...ownerWhere(owner), provider },
            data: { strategy }
        });
    }
}

/** Forget every held strategy. For tests. */
export function resetKeyStrategies(): void {
    held.clear();
}

/**
 * One owner's credentials for one provider in the order a call tries them
 * under that owner's strategy. Failover leaves them as they are and reads
 * nothing more; least-used reads today's calls per key (the same cached read
 * the limits use). Never throws: anything unreadable keeps the owner's order.
 */
export async function orderByStrategy<T extends Distributable>(
    owner: KeyOwner,
    provider: string,
    keys: readonly T[]
): Promise<T[]> {
    if (keys.length < 2) return [...keys];
    const strategy = await keyStrategyFor(owner, provider);
    if (strategy === "failover") return [...keys];
    if (strategy === "round_robin")
        return distribute(keys, strategy, { turn: nextTurn(ownerTag(owner), provider) });
    try {
        const ids = keys.flatMap((key) => (key.keyId ? [key.keyId] : []));
        const spend = await keySpend(ids);
        const used = new Map([...spend].map(([id, spent]) => [id, spent.requestsToday] as const));
        return distribute(keys, strategy, { used });
    } catch {
        return [...keys];
    }
}
