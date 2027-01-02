/**
 * The track of a race game, apart from any one game: stepping along it, what a
 * special square does, and whose turn comes next. A pawn's place is how far
 * along its own way it is, so a shared ring, a private home stretch and a
 * single shared road are all the same arithmetic.
 */

import type { RaceEvent, RaceState } from "./types";

/** Where a pawn waits before it enters the track. */
export const HOME = -1;

/** What happens to a throw that would pass the last square. */
export type Overshoot = "refuse" | "bounce";

/** What a special square does to the pawn that lands on it, as data. */
export type SquareEffect = { readonly event: RaceEvent } & (
    | { readonly type: "jump"; readonly to: number; readonly again: boolean }
    | { readonly type: "back"; readonly to: number }
    /** `rescue`: another pawn reaching or passing the square frees this one. */
    | { readonly type: "wait"; readonly turns: number; readonly rescue: boolean }
);

/** The squares stepped through from `from` by `steps`, the start first, or null
 *  where the throw is not allowed. */
export function trail(
    from: number,
    steps: number,
    finish: number,
    overshoot: Overshoot
): number[] | null {
    if (overshoot === "refuse" && from + steps > finish) return null;
    const squares = [from];
    let at = from;
    let way = 1;
    for (let step = 0; step < steps; step++) {
        if (at === finish) way = -1;
        at += way;
        squares.push(at);
    }
    return squares;
}

/** The next seat to play, using up the turns of those who have to miss one. */
export function passTurn(state: RaceState): RaceState {
    const seats = state.pawns.length;
    const skips = [...state.skips];
    let turn = (state.turn + 1) % seats;
    // Ends: every pass over a waiting seat uses one of its turns, and two or
    // more are still racing while a turn is passed
    while (state.finished?.includes(turn) || skips[turn]! > 0) {
        if (!state.finished?.includes(turn)) skips[turn]!--;
        turn = (turn + 1) % seats;
    }
    return { ...state, turn, skips, step: "roll", pending: [], bonus: [], again: false, streak: 0 };
}

export function freshRace(pawns: number[][], first: number): RaceState {
    return {
        pawns,
        turn: first,
        step: "roll",
        dice: [],
        pending: [],
        bonus: [],
        again: false,
        streak: 0,
        skips: pawns.map(() => 0),
        last: null,
        trail: [],
        winner: null,
        rolls: 0,
        ply: 0,
        events: [],
        actor: first
    };
}

/** The state once `seats` are all in (one, or a pair): the next place taken, and
 *  the game over when only one side is left, or at once where only the winner is
 *  played for. */
export function comeIn(
    state: RaceState,
    seats: number | readonly number[],
    ranking: boolean
): RaceState {
    const side = typeof seats === "number" ? [seats] : seats;
    const finished = [...(state.finished ?? []), ...side];
    const rest = state.pawns.map((_, each) => each).filter((each) => !finished.includes(each));
    if (ranking && rest.length > side.length) return passTurn({ ...state, finished });
    const winner = finished[0]!;
    return {
        ...state,
        ...(ranking ? { finished: [...finished, ...rest] } : {}),
        winner,
        winners: finished.slice(0, side.length),
        step: "roll",
        pending: [],
        bonus: []
    };
}

export function withPawn(
    pawns: RaceState["pawns"],
    seat: number,
    pawn: number,
    at: number
): number[][] {
    return pawns.map((own, index) =>
        own.map((each, i) => (index === seat && i === pawn ? at : each))
    );
}
