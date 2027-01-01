/**
 * The Spanish deck: four suits of ranks 1 to 12, and two jokers. A card is a
 * number, the same one in every game that uses the deck: the games leave out
 * what they do not play with (most leave the 8 and the 9).
 */

export const SPANISH_SUITS = ["coins", "cups", "swords", "clubs"] as const;
export type SpanishSuit = 0 | 1 | 2 | 3;

export const RANKS = 12;
export const JOKERS = [48, 49] as const;

export const isJoker = (card: number): boolean => card >= JOKERS[0];
export const suitOf = (card: number): SpanishSuit => Math.floor(card / RANKS) as SpanishSuit;
export const rankOf = (card: number): number => (card % RANKS) + 1;
export const cardOf = (suit: number, rank: number): number => suit * RANKS + rank - 1;

/** The ranks a deck holds: 1 to 7 and the three figures, or all twelve. */
export const ranksOf = (eightNine: boolean): readonly number[] =>
    eightNine ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] : [1, 2, 3, 4, 5, 6, 7, 10, 11, 12];

export function spanishDeck({ eightNine = false, jokers = false } = {}): number[] {
    const cards = [0, 1, 2, 3].flatMap((suit) =>
        ranksOf(eightNine).map((rank) => cardOf(suit, rank))
    );
    return jokers ? [...cards, ...JOKERS] : cards;
}
