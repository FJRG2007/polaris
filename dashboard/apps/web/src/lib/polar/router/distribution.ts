/**
 * How Polar spreads calls over one owner's keys for one provider.
 *
 * - `failover` (the default): the owner's order, the first healthy key always
 *   first, the next one only when it is refused, cooling or spent. What every
 *   key list did before there was a choice.
 * - `round_robin`: each call starts one key further along the healthy keys,
 *   so several free-tier keys share the load instead of the first one
 *   burning through its allowance while the rest sit idle.
 * - `least_used`: the healthy key that has answered the fewest calls today
 *   goes first.
 *
 * Whatever the strategy, a key that is cooling down goes to the back rather
 * than out: the router still steps over it, and if every other key fails it
 * is there to be asked when its cool-down ends. The rest of the list keeps
 * the owner's order, so a failover past the first key is predictable.
 *
 * Client-safe: the ordering is pure; the strategy store is `key-strategy.ts`.
 */

export const KEY_STRATEGIES = ["failover", "round_robin", "least_used"] as const;
export type KeyStrategy = (typeof KEY_STRATEGIES)[number];

export const DEFAULT_KEY_STRATEGY: KeyStrategy = "failover";

/** A stored strategy read whole; anything else is the default. */
export function keyStrategyOf(value: unknown): KeyStrategy {
    return (KEY_STRATEGIES as readonly string[]).includes(value as string)
        ? (value as KeyStrategy)
        : DEFAULT_KEY_STRATEGY;
}

/** What the ordering reads of one credential. */
export interface Distributable {
    keyId?: string;
    coolingUntil?: Date | null;
}

/** Whether a key is cooling down at `now`. */
function cooling(key: Distributable, now: number): boolean {
    return Boolean(key.coolingUntil && key.coolingUntil.getTime() > now);
}

/**
 * These keys in the order a call tries them under a strategy. `turn` is the
 * round-robin position (any integer; it is taken modulo the healthy keys),
 * `used` the calls each key answered today, for least-used. Pure.
 */
export function distribute<T extends Distributable>(
    keys: readonly T[],
    strategy: KeyStrategy,
    context: { turn?: number; used?: ReadonlyMap<string, number>; now?: number } = {}
): T[] {
    if (strategy === "failover" || keys.length < 2) return [...keys];
    const now = context.now ?? Date.now();
    const healthy = keys.filter((key) => !cooling(key, now));
    const resting = keys.filter((key) => cooling(key, now));
    if (healthy.length < 2) return [...healthy, ...resting];
    if (strategy === "round_robin") {
        const start = (((context.turn ?? 0) % healthy.length) + healthy.length) % healthy.length;
        return [...healthy.slice(start), ...healthy.slice(0, start), ...resting];
    }
    const used = context.used ?? new Map<string, number>();
    const ranked = healthy
        .map((key, index) => ({ key, index, calls: key.keyId ? (used.get(key.keyId) ?? 0) : 0 }))
        .sort((a, b) => a.calls - b.calls || a.index - b.index)
        .map((entry) => entry.key);
    return [...ranked, ...resting];
}

/** Most owner/provider pairs whose round-robin position is held. */
export const TURNS_MOST = 20_000;

const turns = new Map<string, number>();

/**
 * The next round-robin position for an owner's provider, counted in this
 * process. Bounded: past `TURNS_MOST` pairs the oldest is forgotten and simply
 * starts again at the first key, which is still a spread.
 */
export function nextTurn(owner: string | null, provider: string): number {
    const key = `${owner ?? "instance"}\u0000${provider}`;
    const turn = turns.get(key) ?? 0;
    turns.delete(key);
    turns.set(key, (turn + 1) % 1_000_000);
    while (turns.size > TURNS_MOST) {
        const oldest = turns.keys().next().value;
        if (oldest === undefined) break;
        turns.delete(oldest);
    }
    return turn;
}

/** How many positions are held, and a way to forget them. For tests. */
export function turnsHeld(): number {
    return turns.size;
}
export function resetTurns(): void {
    turns.clear();
}
