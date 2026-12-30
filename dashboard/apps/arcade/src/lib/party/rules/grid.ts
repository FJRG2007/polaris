/** The two grid games, as pure rules: three in a row (3x3) and four in a row
 *  (7x6, pieces fall to the lowest free cell). A board is row by row, top first. */

import { choice, toggle, type HouseRules, type RuleOptions } from "./options";

export type Seat = 0 | 1;
export type Cell = Seat | null;

export interface GridShape {
    readonly width: number;
    readonly height: number;
    /** How many in a row win. */
    readonly need: number;
    /** Whether a move names a column and the piece falls down it. */
    readonly gravity: boolean;
    /** Whether a piece of your own may be taken out of the bottom of a column. */
    readonly popOut?: boolean;
    /** Whether completing the line loses. */
    readonly misere?: boolean;
}

export const THREE: GridShape = { width: 3, height: 3, need: 3, gravity: false };
export const FOUR: GridShape = { width: 7, height: 6, need: 4, gravity: true };

export const THREE_OPTIONS: RuleOptions = {
    board: choice("3", "4", "5"),
    misere: toggle(false)
};

export const FOUR_OPTIONS: RuleOptions = {
    board: choice("7x6", "6x5", "8x7", "9x7"),
    popOut: toggle(false)
};

/** The board a game is played on under these rules. A board wider than three
 *  asks for four in a row. */
export function gridShape(four: boolean, rules: HouseRules = {}): GridShape {
    if (four) {
        const [width = 7, height = 6] = String(rules.board ?? "7x6").split("x").map(Number);
        return { ...FOUR, width, height, popOut: rules.popOut === true };
    }
    const side = Number(rules.board ?? 3);
    const need = side === 3 ? 3 : 4;
    return { ...THREE, width: side, height: side, need, misere: rules.misere === true };
}

export function emptyBoard(shape: GridShape): Cell[] {
    return new Array<Cell>(shape.width * shape.height).fill(null);
}

/** The cell a move lands in: the named cell, or the lowest free one of the
 *  named column. Null where the move is not allowed. */
export function landing(board: readonly Cell[], shape: GridShape, move: number): number | null {
    if (!Number.isInteger(move) || move < 0) return null;
    if (!shape.gravity) return move < board.length && board[move] === null ? move : null;
    if (move >= shape.width) return null;
    for (let row = shape.height - 1; row >= 0; row--) {
        const cell = row * shape.width + move;
        if (board[cell] === null) return cell;
    }
    return null;
}

/** Whether `seat` may pop the bottom piece of a column: the move `width + column`. */
export function canPop(
    board: readonly Cell[],
    shape: GridShape,
    seat: Seat,
    column: number
): boolean {
    if (!shape.popOut || column < 0 || column >= shape.width) return false;
    return board[(shape.height - 1) * shape.width + column] === seat;
}

/** The moves that may be made; popping is only listed where `seat` is given. */
export function legalMoves(board: readonly Cell[], shape: GridShape, seat?: Seat): number[] {
    const count = shape.gravity ? shape.width : board.length;
    const moves = Array.from({ length: count }, (_, move) => move).filter(
        (move) => landing(board, shape, move) !== null
    );
    if (seat !== undefined)
        for (let column = 0; column < shape.width; column++)
            if (canPop(board, shape, seat, column)) moves.push(shape.width + column);
    return moves;
}

export interface Played {
    readonly board: Cell[];
    /** The cell the move is shown at. */
    readonly cell: number;
    readonly line: number[];
    readonly winner: Seat | "draw" | null;
}

/** What `move` by `seat` leads to, or null where it is not allowed. A pop that
 *  lines up both colors is the popper's. */
export function playGrid(
    board: readonly Cell[],
    shape: GridShape,
    seat: Seat,
    move: number
): Played | null {
    const other: Seat = seat === 0 ? 1 : 0;
    const next = [...board];
    let cell = landing(board, shape, move);
    if (cell !== null) next[cell] = seat;
    else {
        const column = move - shape.width;
        if (!shape.gravity || !canPop(board, shape, seat, column)) return null;
        for (let row = shape.height - 1; row > 0; row--)
            next[row * shape.width + column] = next[(row - 1) * shape.width + column]!;
        next[column] = null;
        cell = (shape.height - 1) * shape.width + column;
    }
    const mine = winningLine(next, shape, seat);
    const line = mine ?? winningLine(next, shape, other);
    if (line) {
        const made = mine ? seat : other;
        const winner: Seat = shape.misere ? (made === 0 ? 1 : 0) : made;
        return { board: next, cell, line, winner };
    }
    const stuck = legalMoves(next, shape, other).length === 0;
    return { board: next, cell, line: [], winner: stuck ? "draw" : null };
}

/** The cells of a completed line, of `only` where given, or null. */
export function winningLine(
    board: readonly Cell[],
    shape: GridShape,
    only?: Seat
): number[] | null {
    const { width, height, need } = shape;
    const directions = [
        [1, 0],
        [0, 1],
        [1, 1],
        [1, -1]
    ] as const;
    for (let row = 0; row < height; row++) {
        for (let column = 0; column < width; column++) {
            const owner = board[row * width + column];
            if (owner === null || owner === undefined) continue;
            if (only !== undefined && owner !== only) continue;
            for (const [dx, dy] of directions) {
                const endColumn = column + dx * (need - 1);
                const endRow = row + dy * (need - 1);
                if (endColumn < 0 || endColumn >= width || endRow < 0 || endRow >= height) continue;
                const line = Array.from(
                    { length: need },
                    (_, step) => (row + dy * step) * width + column + dx * step
                );
                if (line.every((cell) => board[cell] === owner)) return line;
            }
        }
    }
    return null;
}
