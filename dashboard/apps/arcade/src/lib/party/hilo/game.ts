/** Higher or lower: on your turn, say which way the next card or number goes. A
 *  run of right calls is worth more each time; a tie costs nothing. */

import { best, shuffled, type Actor, type Context, type ExtraBase } from "../extra";

export const CARD_LOW = 2;
export const NUMBER_HIGH = 100;

export interface Call {
    readonly by: string;
    /** Null where their time ran out. */
    readonly higher: boolean | null;
    readonly previous: number;
    readonly drawn: number;
    /** Null on a tie, which counts for nothing. */
    readonly right: boolean | null;
    readonly points: number;
}

export interface HiloState extends ExtraBase {
    readonly kind: "hilo";
    readonly deck: "cards" | "numbers";
    /** Cards left to draw, as 0 to 51. */
    readonly pile: readonly number[];
    /** The card or number showing. */
    readonly card: number;
    readonly turn: string;
    readonly calls: number;
    readonly rounds: number;
    readonly streaks: Readonly<Record<string, number>>;
    readonly last: Call | null;
}

/** A card's rank (2 to 14, the ace highest); a number is itself. */
export const rankOf = (deck: HiloState["deck"], card: number): number =>
    deck === "cards" ? CARD_LOW + (card % 13) : card;

function draw(state: Pick<HiloState, "deck" | "pile">, random: () => number) {
    if (state.deck === "numbers")
        return { card: 1 + Math.floor(random() * NUMBER_HIGH), pile: state.pile };
    const pile = state.pile.length ? state.pile : shuffled(52, random);
    return { card: pile[0]!, pile: pile.slice(1) };
}

const until = (context: Context) => {
    const seconds = Number(context.rules.turnSeconds);
    return context.timed && seconds ? context.now + seconds * 1000 : null;
};

export function startHilo(context: Context): HiloState {
    const deck = context.rules.deck as HiloState["deck"];
    return {
        kind: "hilo",
        deck,
        ...draw({ deck, pile: [] }, context.random),
        turn: context.players[0]!.id,
        calls: 0,
        rounds: Number(context.rules.rounds),
        streaks: {},
        last: null,
        deadline: until(context),
        over: false,
        ply: 0,
        scores: {},
        winnerIds: null
    };
}

/** The player after `id`, by seat. */
const after = (context: Context, id: string) => {
    const seat = context.players.findIndex((player) => player.id === id);
    return context.players[(seat + 1) % context.players.length]!.id;
};

function settle(state: HiloState, higher: boolean | null, context: Context): HiloState {
    const by = state.turn;
    const next =
        higher === null
            ? { card: state.card, pile: state.pile }
            : draw(state, context.random);
    const previous = rankOf(state.deck, state.card);
    const drawn = rankOf(state.deck, next.card);
    const right = higher === null ? false : drawn === previous ? null : drawn > previous === higher;
    const held = state.streaks[by] ?? 0;
    const streak = right === null ? held : right ? held + 1 : 0;
    const points = right ? streak : 0;
    const calls = state.calls + 1;
    const scores = { ...state.scores, [by]: (state.scores[by] ?? 0) + points };
    const over = calls >= state.rounds * context.players.length;
    const ids = context.players.map((player) => player.id);
    return {
        ...state,
        ...next,
        calls,
        scores,
        streaks: { ...state.streaks, [by]: streak },
        last: { by, higher, previous: state.card, drawn: next.card, right, points },
        turn: after(context, by),
        ply: state.ply + 1,
        deadline: over ? null : until(context),
        over,
        winnerIds: over ? best(ids, scores) : null
    };
}

export type HiloAction = { type: "guess"; higher: boolean; at: number };

export function actHilo(
    state: HiloState,
    actor: Actor,
    action: HiloAction,
    context: Context
): HiloState | null {
    if (state.over || actor.playerId !== state.turn || action.at !== state.calls) return null;
    return settle(state, action.higher, context);
}

export function tickHilo(state: HiloState, context: Context): HiloState | null {
    return state.over ? null : settle(state, null, context);
}

export function leaveHilo(state: HiloState, id: string, context: Context): HiloState {
    if (state.turn !== id) return state;
    // The seat is already gone: its turn goes to whoever sat first
    return { ...state, turn: context.players[0]!.id, deadline: until(context) };
}

export interface HiloView {
    readonly kind: "hilo";
    readonly deck: HiloState["deck"];
    readonly card: number;
    readonly turn: string;
    readonly calls: number;
    readonly round: number;
    readonly rounds: number;
    readonly streaks: Readonly<Record<string, number>>;
    readonly last: Call | null;
    readonly seconds: number;
    readonly remainingMs: number | null;
    readonly winnerIds: readonly string[] | null;
}

export function viewHilo(state: HiloState, context: Context): HiloView {
    const seats = Math.max(1, context.players.length);
    return {
        kind: "hilo",
        deck: state.deck,
        card: state.card,
        turn: state.turn,
        calls: state.calls,
        round: Math.min(state.rounds, Math.floor(state.calls / seats) + 1),
        rounds: state.rounds,
        streaks: state.streaks,
        last: state.last,
        seconds: Number(context.rules.turnSeconds),
        remainingMs: state.deadline === null ? null : Math.max(0, state.deadline - context.now),
        winnerIds: state.winnerIds
    };
}
