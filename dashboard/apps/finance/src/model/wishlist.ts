/**
 * A wish and the prices seen for it: the lowest and the latest, whether the
 * latest is at or under the price it is worth buying at, and how far it moved
 * from the first one seen. Ported from the source app's `lib/wishlist`.
 * Client-safe.
 */

export interface WishPrice {
    readonly cents: number;
    readonly seenOn: string;
    readonly store: string;
}

export interface WishState {
    readonly latest: WishPrice | null;
    readonly lowest: WishPrice | null;
    /** The latest price is at or under the target. */
    readonly atTarget: boolean;
    /** Change from the first price seen to the latest, in basis points; null with fewer than two. */
    readonly changeBps: number | null;
}

export function wishState(targetCents: number | null, prices: readonly WishPrice[]): WishState {
    if (prices.length === 0) return { latest: null, lowest: null, atTarget: false, changeBps: null };
    const ordered = [...prices].sort((a, b) => a.seenOn.localeCompare(b.seenOn));
    const first = ordered[0]!;
    const latest = ordered.at(-1)!;
    const lowest = ordered.reduce((low, one) => (one.cents < low.cents ? one : low), first);
    return {
        latest,
        lowest,
        atTarget: targetCents !== null && latest.cents <= targetCents,
        changeBps: ordered.length > 1 ? Math.round(((latest.cents - first.cents) / first.cents) * 10_000) : null
    };
}
