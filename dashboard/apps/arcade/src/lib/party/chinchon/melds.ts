/**
 * The best way to lay a hand down: sets of one rank and runs of one suit, three
 * cards or more, chosen so that the cards left over are worth the least. A hand
 * is eight cards at most, so every grouping is tried.
 */

import * as deck from "../cards/spanish";

/** What a joker left over costs. */
export const JOKER_POINTS = 25;
export const RUN_HAND = 7;

/** A card left over costs its number; a figure, ten. */
export const looseValue = (card: number): number =>
    deck.isJoker(card) ? JOKER_POINTS : Math.min(10, deck.rankOf(card));

/** Whether the cards are a set or a run. Jokers stand for what is missing, and
 *  at least two cards must be real ones. */
export function isMeld(cards: readonly number[], eightNine = false): boolean {
    if (cards.length < 3) return false;
    const real = cards.filter((card) => !deck.isJoker(card));
    if (real.length < 2) return false;
    if (real.every((card) => deck.rankOf(card) === deck.rankOf(real[0]!))) return true;
    if (!real.every((card) => deck.suitOf(card) === deck.suitOf(real[0]!))) return false;
    const ranks = deck.ranksOf(eightNine);
    // Without the 8 and 9 the jack follows the seven
    const at = real.map((card) => ranks.indexOf(deck.rankOf(card))).sort((a, b) => a - b);
    return (
        at[0]! >= 0 &&
        new Set(at).size === at.length &&
        at[at.length - 1]! - at[0]! < cards.length &&
        cards.length <= ranks.length
    );
}

export interface Arrangement {
    readonly melds: readonly (readonly number[])[];
    readonly loose: readonly number[];
    /** What the loose cards are worth. */
    readonly points: number;
}

export function arrange(hand: readonly number[], eightNine = false): Arrangement {
    const full = (1 << hand.length) - 1;
    const cardsIn = (mask: number) => hand.filter((_, at) => mask & (1 << at));
    const melds: number[] = [];
    for (let mask = 1; mask <= full; mask++)
        if (isMeld(cardsIn(mask), eightNine)) melds.push(mask);
    const best = new Map<number, { points: number; used: number[] }>();
    /** The cheapest way to lay down what `mask` holds. */
    const solve = (mask: number): { points: number; used: number[] } => {
        if (!mask) return { points: 0, used: [] };
        const known = best.get(mask);
        if (known) return known;
        const first = mask & -mask;
        const rest = solve(mask ^ first);
        let found = { points: rest.points + looseValue(cardsIn(first)[0]!), used: rest.used };
        for (const meld of melds) {
            if (!(meld & first) || (meld & mask) !== meld) continue;
            const after = solve(mask ^ meld);
            if (after.points < found.points)
                found = { points: after.points, used: [meld, ...after.used] };
        }
        best.set(mask, found);
        return found;
    };
    const { points, used } = solve(full);
    const laid = used.reduce((mask, meld) => mask | meld, 0);
    return { melds: used.map(cardsIn), loose: cardsIn(full & ~laid), points };
}

/** Seven cards of one suit in a row, none of them a joker. */
export const isChinchon = (hand: readonly number[], eightNine = false): boolean =>
    hand.length === RUN_HAND &&
    !hand.some(deck.isJoker) &&
    new Set(hand.map(deck.suitOf)).size === 1 &&
    isMeld(hand, eightNine);
