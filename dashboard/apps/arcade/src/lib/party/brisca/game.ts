/**
 * Brisca: forty cards, three in hand, a trump face up under the stock. No suit
 * has to be followed: the highest trump takes the trick, else the highest of
 * the suit led. Seats alternate between two sides, so four play as two pairs.
 * Pure: the engine holds the state and only `briscaView` of it ever leaves.
 */

import * as deck from "../cards/spanish";
import type { HouseRules } from "../rules/options";
import { freshSeed, shuffled, type Seed } from "../cards/random";

export const HAND = 3;
export const TOTAL_POINTS = 120;

/** What a card is worth, by rank; the others are worth nothing. */
const POINTS: Readonly<Record<number, number>> = { 1: 11, 3: 10, 12: 4, 11: 3, 10: 2 };
export const pointsOf = (card: number): number => POINTS[deck.rankOf(card)] ?? 0;

/** Ranks from the weakest to the strongest. */
const ORDER = [2, 4, 5, 6, 7, 10, 11, 12, 3, 1];
export const strength = (card: number): number => ORDER.indexOf(deck.rankOf(card));

export const sideOf = (seat: number): 0 | 1 => (seat % 2) as 0 | 1;

export interface Play {
    readonly seat: number;
    readonly card: number;
}

export type BriscaEvent = "deal" | "play" | "trick" | "swap" | "sing" | "scored";

export interface BriscaState {
    /** The next card drawn is the last one, so the trump is the first. */
    readonly draw: readonly number[];
    readonly hands: readonly (readonly number[])[];
    /** The card face up under the stock; its suit is trumps all deal. */
    readonly trump: number;
    readonly trick: readonly Play[];
    readonly last: { readonly plays: readonly Play[]; readonly winner: number } | null;
    readonly turn: number;
    readonly starter: number;
    readonly points: readonly [number, number];
    /** Tricks each side has taken this deal. */
    readonly tricks: readonly [number, number];
    /** Suits already sung this deal. */
    readonly sung: readonly number[];
    /** Deals each side has won in this match. */
    readonly deals: readonly [number, number];
    /** "scored" between the deals of a best of three, and once it is over. */
    readonly step: "play" | "scored";
    /** The winning side, or "draw"; null while on. */
    readonly winner: number | "draw" | null;
    /** Every seat of the winning side. */
    readonly winners: readonly number[] | null;
    readonly ply: number;
    readonly events: readonly BriscaEvent[];
    readonly actor: number;
}

export interface BriscaAction {
    readonly do: string;
    readonly card?: number;
    /** The suit sung. */
    readonly color?: number;
}

export function startDeal(
    seats: number,
    starter: number,
    seed: Seed = freshSeed(),
    deals: readonly [number, number] = [0, 0],
    ply = 0
): BriscaState {
    const cards = shuffled(deck.spanishDeck(), seed, 0);
    const hands: number[][] = Array.from({ length: seats }, () => []);
    for (let round = 0; round < HAND; round++)
        for (let at = 0; at < seats; at++) hands[(starter + at) % seats]!.push(cards.pop()!);
    const trump = cards.pop()!;
    return {
        draw: [trump, ...cards],
        hands,
        trump,
        trick: [],
        last: null,
        turn: starter % seats,
        starter: starter % seats,
        points: [0, 0],
        tricks: [0, 0],
        sung: [],
        deals,
        step: "play",
        winner: null,
        winners: null,
        ply,
        events: ["deal"],
        actor: starter % seats
    };
}

/** The play that takes the trick so far. */
export function leading(trick: readonly Play[], trumpSuit: number): Play | null {
    let best: Play | null = null;
    for (const play of trick) {
        if (!best) best = play;
        else {
            const suit = deck.suitOf(play.card);
            const beats =
                suit === deck.suitOf(best.card)
                    ? strength(play.card) > strength(best.card)
                    : suit === trumpSuit;
            if (beats) best = play;
        }
    }
    return best;
}

/** The card that may be traded for the face-up trump: the seven for a card
 *  worth points, the two for a seven or lower. */
function exchangeCard(state: BriscaState): number | null {
    if (deck.rankOf(state.trump) === 2) return null;
    return deck.cardOf(deck.suitOf(state.trump), pointsOf(state.trump) > 0 ? 7 : 2);
}

export interface BriscaOptions {
    readonly playable: readonly number[];
    /** The card of the hand that may take the trump's place. */
    readonly swap: number | null;
    /** The suits whose knight and king may be sung. */
    readonly sing: readonly number[];
    readonly next: boolean;
}

const NO_OPTIONS: BriscaOptions = { playable: [], swap: null, sing: [], next: false };

export function briscaOptions(state: BriscaState, seat: number, rules: HouseRules): BriscaOptions {
    const hand = state.hands[seat] ?? [];
    const turn = state.step === "play" && state.winner === null && state.turn === seat;
    // Both take a trick already won, and nothing yet on the table
    const before = turn && state.trick.length === 0 && state.tricks[sideOf(seat)] > 0;
    const card = before && rules.exchange === true ? exchangeCard(state) : null;
    return {
        playable: turn ? hand : [],
        swap: card !== null && state.draw.length > 0 && hand.includes(card) ? card : null,
        sing:
            before && rules.songs === true
                ? [0, 1, 2, 3].filter(
                      (suit) =>
                          !state.sung.includes(suit) &&
                          hand.includes(deck.cardOf(suit, 11)) &&
                          hand.includes(deck.cardOf(suit, 12))
                  )
                : [],
        next: state.step === "scored" && state.winner === null
    };
}

/** Ends the deal where no card is left to play, and the match where it is won. */
function settle(state: BriscaState, rules: HouseRules): BriscaState {
    if (state.hands.some((hand) => hand.length)) return state;
    const [a, b] = state.points;
    const taken = a === b ? null : a > b ? 0 : 1;
    const deals: [number, number] = [state.deals[0], state.deals[1]];
    if (taken !== null) deals[taken] += 1;
    const match = rules.deals === "three";
    const side = match ? (deals[0] >= 2 ? 0 : deals[1] >= 2 ? 1 : null) : taken;
    // A drawn single deal is a drawn match; a best of three plays on
    const winner = side !== null ? side : match ? null : "draw";
    return {
        ...state,
        deals,
        step: "scored",
        winner,
        winners:
            typeof winner === "number"
                ? state.hands.map((_, seat) => seat).filter((seat) => sideOf(seat) === winner)
                : null,
        events: [...state.events, "scored"]
    };
}

export function actBrisca(
    state: BriscaState,
    seat: number,
    action: BriscaAction,
    rules: HouseRules,
    seed?: Seed
): BriscaState | null {
    const may = briscaOptions(state, seat, rules);
    const base = { ...state, ply: state.ply + 1, actor: seat };
    if (action.do === "next") {
        if (!may.next) return null;
        const seats = state.hands.length;
        return startDeal(seats, state.starter + 1, seed ?? freshSeed(), state.deals, base.ply);
    }
    if (action.do === "swap") {
        const card = may.swap;
        if (card === null) return null;
        return {
            ...base,
            trump: card,
            draw: state.draw.map((each) => (each === state.trump ? card : each)),
            hands: state.hands.map((hand, at) =>
                at === seat ? hand.map((each) => (each === card ? state.trump : each)) : hand
            ),
            events: ["swap"]
        };
    }
    if (action.do === "sing") {
        const suit = action.color;
        if (suit === undefined || !may.sing.includes(suit)) return null;
        const points: [number, number] = [state.points[0], state.points[1]];
        points[sideOf(seat)] += suit === deck.suitOf(state.trump) ? 40 : 20;
        return { ...base, points, sung: [...state.sung, suit], events: ["sing"] };
    }
    const card = action.card;
    if (action.do !== "play" || card === undefined || !may.playable.includes(card)) return null;
    const seats = state.hands.length;
    const hands = state.hands.map((hand, at) =>
        at === seat ? hand.filter((each) => each !== card) : [...hand]
    );
    const trick = [...state.trick, { seat, card }];
    if (trick.length < seats)
        return { ...base, hands, trick, turn: (seat + 1) % seats, events: ["play"] };
    const winner = leading(trick, deck.suitOf(state.trump))!.seat;
    const side = sideOf(winner);
    const points: [number, number] = [state.points[0], state.points[1]];
    points[side] += trick.reduce((sum, each) => sum + pointsOf(each.card), 0);
    const tricks: [number, number] = [state.tricks[0], state.tricks[1]];
    tricks[side] += 1;
    const draw = [...state.draw];
    for (let at = 0; at < seats && draw.length; at++)
        hands[(winner + at) % seats]!.push(draw.pop()!);
    return settle(
        {
            ...base,
            hands,
            draw,
            trick: [],
            last: { plays: trick, winner },
            turn: winner,
            points,
            tricks,
            events: ["play", "trick"]
        },
        rules
    );
}

/** What a seat may know: its own cards, everyone's count and what lies open. */
export function briscaView(state: BriscaState, viewer: number | null, rules: HouseRules) {
    const { draw, hands, ...open } = state;
    return {
        ...open,
        drawSize: draw.length,
        hand: viewer === null ? [] : [...(hands[viewer] ?? [])],
        counts: hands.map((hand) => hand.length),
        options: viewer === null ? NO_OPTIONS : briscaOptions(state, viewer, rules)
    };
}

export type BriscaView = ReturnType<typeof briscaView>;
