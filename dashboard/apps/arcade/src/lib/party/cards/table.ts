/**
 * What any card game has on its table: a draw pile, a discard pile, one hidden
 * hand per seat and whose turn it is. A card is the index of its entry in the
 * game's deck definition, so the state is plain data. Nothing here knows a rule.
 *
 * `seenBy` is the one way a hand leaves the table: a seat gets its own cards
 * and everyone else's count.
 */

import { shuffled, type Seed } from "./random";

export interface Table {
    /** The next card to be drawn is the last one. */
    readonly draw: readonly number[];
    /** The card on top is the last one. */
    readonly discard: readonly number[];
    readonly hands: readonly (readonly number[])[];
    readonly seed: Seed;
    /** Shuffles made: each one is its own stream of the seed. */
    readonly shuffles: number;
}

/** A shuffled deck dealt one card at a time round the seats. */
export function deal(deckSize: number, seats: number, each: number, seed: Seed): Table {
    const draw = shuffled(
        Array.from({ length: deckSize }, (_, card) => card),
        seed,
        0
    );
    const hands: number[][] = Array.from({ length: seats }, () => []);
    for (let round = 0; round < each; round++)
        for (const hand of hands) {
            const card = draw.pop();
            if (card !== undefined) hand.push(card);
        }
    return { draw, discard: [], hands, seed, shuffles: 1 };
}

/** The table with `seat` holding up to `count` more cards. An empty draw pile is
 *  refilled from the discards under the top one; with none left, fewer are drawn. */
export function drawCards(
    table: Table,
    seat: number,
    count: number
): { table: Table; drawn: number[]; reshuffled: boolean } {
    let draw = [...table.draw];
    let discard = table.discard;
    let shuffles = table.shuffles;
    let reshuffled = false;
    const drawn: number[] = [];
    while (drawn.length < count) {
        if (!draw.length) {
            if (discard.length < 2) break;
            draw = shuffled(discard.slice(0, -1), table.seed, shuffles++);
            discard = discard.slice(-1);
            reshuffled = true;
        }
        drawn.push(draw.pop()!);
    }
    const hands = table.hands.map((hand, at) => (at === seat ? [...hand, ...drawn] : hand));
    return { table: { ...table, draw, discard, hands, shuffles }, drawn, reshuffled };
}

/** `card` out of `seat`'s hand and onto the discard pile, or null where the seat
 *  does not hold it. */
export function discardCard(table: Table, seat: number, card: number): Table | null {
    if (!table.hands[seat]?.includes(card)) return null;
    return {
        ...table,
        discard: [...table.discard, card],
        hands: table.hands.map((hand, at) =>
            at === seat ? hand.filter((each) => each !== card) : hand
        )
    };
}

export type Direction = 1 | -1;

/** The seat `steps` places on from `seat`, the way play is going. */
export const seatAfter = (seat: number, direction: Direction, seats: number, steps = 1) =>
    (((seat + direction * steps) % seats) + seats) % seats;

/** Each seat hands its cards to the next one, the way play is going. */
export function rotateHands(table: Table, direction: Direction): Table {
    const seats = table.hands.length;
    return {
        ...table,
        hands: table.hands.map((_, seat) => table.hands[seatAfter(seat, direction, seats, -1)]!)
    };
}

export function swapHands(table: Table, a: number, b: number): Table {
    return {
        ...table,
        hands: table.hands.map((hand, seat) =>
            seat === a ? table.hands[b]! : seat === b ? table.hands[a]! : hand
        )
    };
}

/** What `viewer` may know of the hands: its own cards, and how many everyone
 *  holds. Someone without a seat (a TV, a host) gets counts only. */
export function seenBy(table: Table, viewer: number | null) {
    return {
        hand: viewer === null ? [] : [...(table.hands[viewer] ?? [])],
        counts: table.hands.map((hand) => hand.length)
    };
}
