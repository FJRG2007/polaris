/**
 * What the board classics share: a position that is plain data, so it travels
 * to every screen as it is, and the rules that move it on. Whose turn it is
 * lives in the position, since some games give the same player another one.
 */

import type { HouseRules } from "../rules/options";

export type Seat = 0 | 1;

export const EMPTY = -1;

export const BOARD_KINDS = ["gomoku", "reversi", "checkers", "dots", "mancala"] as const;
export type BoardKind = (typeof BOARD_KINDS)[number];

/** What the last move did, for the screens to animate and sound. */
export type BoardEvent = "place" | "flip" | "move" | "capture" | "box" | "sow";

export interface Position {
    /** Per game: stones, discs, pieces (2 and 3 are kings), lines or pit counts. */
    readonly cells: readonly number[];
    /** Who closed each box of dots and boxes; empty in the other games. */
    readonly boxes: readonly number[];
    readonly turn: Seat;
    /** The checkers piece that has to go on jumping. */
    readonly chain: number | null;
    /** Checkers half-moves in a row with no capture and no man moved. */
    readonly quiet: number;
    /** Moves made so far. */
    readonly ply: number;
    readonly event: BoardEvent | null;
    /** Cells the last move changed. */
    readonly changed: readonly number[];
    /** What it took: cells or pits emptied, or the boxes it closed. */
    readonly removed: readonly number[];
    /** Where the last moved piece or sown stones came from. */
    readonly from: number | null;
    /** The seat that had no move and was passed over. */
    readonly skipped: Seat | null;
    readonly winner: Seat | "draw" | null;
    /** The winning stones of gomoku. */
    readonly line: readonly number[];
    /** The house rules it is played under. */
    readonly rules: HouseRules;
    /** Turns in a row the mover has earned, in dots and boxes. */
    readonly streak: number;
}

export interface BoardRules {
    readonly start: (first: Seat, rules?: HouseRules) => Position;
    /** The legal moves of the seat to move; none once the game is over. */
    readonly moves: (position: Position) => number[];
    /** The position after `move`, which has to be one of `moves`. */
    readonly apply: (position: Position, move: number) => Position;
    /** How good a position still being played looks to `seat`. */
    readonly evaluate: (position: Position, seat: Seat) => number;
    /** Narrows and orders what the computer looks at. */
    readonly candidates?: (position: Position, moves: number[]) => number[];
    /** How many moves ahead the hard computer looks. */
    readonly depth: number;
}

export const otherSeat = (seat: Seat): Seat => (seat === 0 ? 1 : 0);

export function freshPosition(
    cells: number[],
    turn: Seat,
    boxes: number[] = [],
    rules: HouseRules = {}
): Position {
    return {
        rules,
        streak: 0,
        cells,
        boxes,
        turn,
        chain: null,
        quiet: 0,
        ply: 0,
        event: null,
        changed: [],
        removed: [],
        from: null,
        skipped: null,
        winner: null,
        line: []
    };
}

/** Who holds more: the winner of the games that are counted at the end. */
export function higher(first: number, second: number): Seat | "draw" {
    return first === second ? "draw" : first > second ? 0 : 1;
}
