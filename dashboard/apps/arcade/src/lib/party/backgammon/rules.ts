/**
 * Backgammon. Each side's checkers are counted from its own end: index 0 is the
 * point one step from off the board, 23 the far end, 24 the bar. So both sides
 * move from high to low, and a side's point `i` is the other's `23 - i`.
 */

import { toggle, type HouseRules, type RuleOptions } from "../rules/options";

export const BACKGAMMON_OPTIONS: RuleOptions = {
    points: { type: "choice", values: ["1", "3", "5", "7", "11"], default: "3" },
    cube: toggle(true)
};

export const BAR = 24;
/** Where a checker borne off is said to go. */
export const OFF = 25;
export const CHECKERS = 15;
const MAX_CUBE = 64;

export type Side = 0 | 1;
/** How many checkers a side has on each of its points and, last, on the bar. */
export type Checkers = readonly number[];
export type Sides = readonly [Checkers, Checkers];

export interface Move {
    readonly from: number;
    readonly die: number;
}

export const encodeMove = ({ from, die }: Move): number => from * 8 + die;
export const decodeMove = (move: number): Move => ({ from: Math.floor(move / 8), die: move % 8 });
/** The point a move lands on, or `OFF`. */
export const landing = ({ from, die }: Move): number => (from - die < 0 ? OFF : from - die);

export type WinKind = "single" | "gammon" | "backgammon" | "dropped";
export type BackgammonEvent =
    "roll" | "move" | "hit" | "off" | "blocked" | "double" | "take" | "game" | "next";

export interface BackgammonState {
    /** Points the match is played to. */
    readonly target: number;
    readonly useCube: boolean;
    readonly sides: Sides;
    readonly turn: Side;
    /** `double`: the other side has to take or drop; `between`: a game ended
     *  and the match goes on. */
    readonly step: "roll" | "move" | "double" | "between";
    /** The dice as last thrown, and those of them not yet played. */
    readonly dice: readonly number[];
    readonly left: readonly number[];
    /** Who threw `dice`. */
    readonly actor: Side;
    readonly cube: number;
    /** Who may double next; null while the cube is in the middle. */
    readonly owner: Side | null;
    readonly score: readonly [number, number];
    readonly game: number;
    /** The one game with no doubling, once a side is a point from the match. */
    readonly crawford: boolean;
    readonly result: {
        readonly winner: Side;
        readonly points: number;
        readonly kind: WinKind;
    } | null;
    /** The match's winner. */
    readonly winner: Side | null;
    /** Checkers moved so far. */
    readonly ply: number;
    /** Throws so far, so the dice tumble for each. */
    readonly rolls: number;
    /** Counts every change, for the sounds. */
    readonly seq: number;
    readonly event: BackgammonEvent;
    readonly last: { readonly side: Side; readonly from: number; readonly to: number } | null;
}

export const other = (side: Side): Side => (side === 0 ? 1 : 0);

export function startingCheckers(): number[] {
    const side = new Array<number>(25).fill(0);
    side[23] = 2;
    side[12] = 5;
    side[7] = 3;
    side[5] = 5;
    return side;
}

export const borneOff = (side: Checkers): number =>
    CHECKERS - side.reduce((sum, each) => sum + each, 0);

export const pipCount = (side: Checkers): number =>
    side.reduce((sum, each, index) => sum + each * (index + 1), 0);

const die = (random: () => number) => 1 + Math.floor(random() * 6);

/** A new game of a match: each side throws one die and the higher starts. */
function opening(random: () => number) {
    let first = die(random);
    let second = die(random);
    // Bounded, so a source that always gives the same number cannot hang it
    for (let tries = 0; first === second && tries < 100; tries++) {
        first = die(random);
        second = die(random);
    }
    if (first === second) second = (first % 6) + 1;
    const turn: Side = first > second ? 0 : 1;
    const dice = [first, second];
    return {
        sides: [startingCheckers(), startingCheckers()] as const,
        turn,
        actor: turn,
        step: "move" as const,
        dice,
        left: dice,
        cube: 1,
        owner: null,
        result: null,
        last: null
    };
}

export function startBackgammon(rules: HouseRules, random: () => number): BackgammonState {
    const target = Number(rules.points);
    return {
        ...opening(random),
        target,
        useCube: rules.cube !== false && target > 1,
        score: [0, 0],
        game: 1,
        crawford: false,
        winner: null,
        ply: 0,
        rolls: 1,
        seq: 1,
        event: "roll"
    };
}

/** The two sides after `side` moves, or null where that move may not be made. */
export function apply(
    sides: Sides,
    side: Side,
    move: Move
): { sides: [Checkers, Checkers]; hit: boolean } | null {
    const own = sides[side];
    const rival = sides[other(side)];
    const { from } = move;
    if (from < 0 || from > BAR || !own[from]) return null;
    // Nothing else moves while a checker waits on the bar
    if (own[BAR] && from !== BAR) return null;
    const to = from - move.die;
    const next = [...own];
    let against: number[] | null = null;
    if (to >= 0) {
        const there = rival[23 - to]!;
        if (there > 1) return null;
        next[to]!++;
        if (there === 1) {
            against = [...rival];
            against[23 - to] = 0;
            against[BAR]!++;
        }
    } else {
        // Bearing off needs every checker home, and a larger die only takes the last
        if (own.some((count, index) => count && index > 5)) return null;
        if (to < -1 && own.some((count, index) => count && index > from)) return null;
    }
    next[from]!--;
    const after: [Checkers, Checkers] = [sides[0], sides[1]];
    after[side] = next;
    if (against) after[other(side)] = against;
    return { sides: after, hit: against !== null };
}

const without = (dice: readonly number[], value: number): number[] => {
    const at = dice.indexOf(value);
    return dice.filter((_, index) => index !== at);
};

/** The most of `dice` that can be played from here. */
function depth(
    sides: Sides,
    side: Side,
    dice: readonly number[],
    seen: Map<string, number>
): number {
    // A side with every checker off has won: what is left of the throw is moot
    if (borneOff(sides[side]) === CHECKERS) return dice.length;
    if (!dice.length) return 0;
    const key = `${sides[0].join()}|${sides[1].join()}|${dice.join()}`;
    const held = seen.get(key);
    if (held !== undefined) return held;
    let best = 0;
    for (const value of new Set(dice)) {
        const rest = without(dice, value);
        for (let from = BAR; from >= 0 && best < dice.length; from--) {
            const played = apply(sides, side, { from, die: value });
            if (played) best = Math.max(best, 1 + depth(played.sides, side, rest, seen));
        }
    }
    seen.set(key, best);
    return best;
}

/**
 * Every move the rules allow next: one that keeps as many of the dice playable
 * as can be, and where only one of two can be played, the larger.
 */
export function legalMoves(sides: Sides, side: Side, dice: readonly number[]): Move[] {
    const seen = new Map<string, number>();
    const moves: { from: number; die: number; uses: number }[] = [];
    for (const value of new Set(dice)) {
        const rest = without(dice, value);
        for (let from = BAR; from >= 0; from--) {
            const played = apply(sides, side, { from, die: value });
            if (played)
                moves.push({ from, die: value, uses: 1 + depth(played.sides, side, rest, seen) });
        }
    }
    const most = Math.max(0, ...moves.map((move) => move.uses));
    let legal = moves.filter((move) => move.uses === most);
    if (most === 1 && dice.length === 2 && dice[0] !== dice[1]) {
        const high = Math.max(...legal.map((move) => move.die));
        legal = legal.filter((move) => move.die === high);
    }
    return legal.map(({ from, die: value }) => ({ from, die: value }));
}

export const movesOf = (state: BackgammonState): Move[] =>
    state.step === "move" ? legalMoves(state.sides, state.turn, state.left) : [];

/** Whether `side` may offer to double now. */
export function mayDouble(state: BackgammonState, side: Side): boolean {
    return (
        state.useCube &&
        !state.crawford &&
        state.winner === null &&
        state.step === "roll" &&
        state.turn === side &&
        state.owner !== other(side) &&
        state.cube < MAX_CUBE &&
        // Already enough to win the match: nothing to gain
        state.score[side] + state.cube < state.target
    );
}

/** What a finished game is worth before the cube. */
function kindOfWin(loser: Checkers): Exclude<WinKind, "dropped"> {
    if (borneOff(loser) > 0) return "single";
    // The winner's home board is the loser's points 18 to 23
    return loser.some((count, index) => count && index >= 18) ? "backgammon" : "gammon";
}

const WORTH: Readonly<Record<WinKind, number>> = {
    single: 1,
    gammon: 2,
    backgammon: 3,
    dropped: 1
};

function endGame(state: BackgammonState, winner: Side, kind: WinKind): BackgammonState {
    const points = WORTH[kind] * state.cube;
    const score: [number, number] = [state.score[0], state.score[1]];
    score[winner] += points;
    return {
        ...state,
        score,
        step: "between",
        turn: winner,
        left: [],
        result: { winner, points, kind },
        winner: score[winner] >= state.target ? winner : null,
        event: "game"
    };
}

/** A throw of the dice, or the start of the match's next game. */
export function roll(
    state: BackgammonState,
    side: Side,
    random: () => number
): BackgammonState | null {
    if (state.winner !== null) return null;
    const stamp = { seq: state.seq + 1, rolls: state.rolls + 1 };
    if (state.step === "between") {
        const { result, score, target } = state;
        // Only the game right after a side first gets a point from the match
        const reached =
            result !== null &&
            score[result.winner] === target - 1 &&
            score[result.winner] - result.points < target - 1;
        return {
            ...state,
            ...opening(random),
            ...stamp,
            game: state.game + 1,
            crawford: reached,
            event: "next"
        };
    }
    if (state.step !== "roll" || state.turn !== side) return null;
    const first = die(random);
    const second = die(random);
    const left = first === second ? [first, first, first, first] : [first, second];
    const thrown: BackgammonState = {
        ...state,
        ...stamp,
        dice: [first, second],
        left,
        actor: side,
        step: "move",
        event: "roll"
    };
    if (legalMoves(thrown.sides, side, left).length) return thrown;
    return { ...thrown, left: [], step: "roll", turn: other(side), event: "blocked" };
}

/** The state after `side` moves a checker, or null where the rules refuse it. */
export function playMove(state: BackgammonState, side: Side, move: Move): BackgammonState | null {
    if (state.winner !== null || state.step !== "move" || state.turn !== side) return null;
    if (!movesOf(state).some((each) => each.from === move.from && each.die === move.die))
        return null;
    const played = apply(state.sides, side, move)!;
    const left = without(state.left, move.die);
    const to = landing(move);
    const next: BackgammonState = {
        ...state,
        sides: played.sides,
        left,
        ply: state.ply + 1,
        seq: state.seq + 1,
        last: { side, from: move.from, to },
        event: played.hit ? "hit" : to === OFF ? "off" : "move"
    };
    if (borneOff(next.sides[side]) === CHECKERS)
        return endGame(next, side, kindOfWin(next.sides[other(side)]));
    if (legalMoves(next.sides, side, left).length) return next;
    return { ...next, left: [], step: "roll", turn: other(side) };
}

export type CubeAction = "double" | "take" | "drop";

/** Offering to double, and the other side's answer. `turn` stays with the one
 *  who offered. */
export function playCube(
    state: BackgammonState,
    side: Side,
    action: CubeAction
): BackgammonState | null {
    const stamp = { seq: state.seq + 1 };
    if (action === "double")
        return mayDouble(state, side)
            ? { ...state, ...stamp, step: "double", event: "double" }
            : null;
    if (state.winner !== null || state.step !== "double" || side === state.turn) return null;
    if (action === "take")
        return {
            ...state,
            ...stamp,
            step: "roll",
            cube: state.cube * 2,
            owner: side,
            event: "take"
        };
    return endGame({ ...state, ...stamp }, state.turn, "dropped");
}

/** The side that has something to do. */
export const dueSide = (state: BackgammonState): Side =>
    state.step === "double" ? other(state.turn) : state.turn;
