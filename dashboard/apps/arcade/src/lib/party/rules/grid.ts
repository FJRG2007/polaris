/** The two grid games, as pure rules: three in a row (3x3) and four in a row
 *  (7x6, pieces fall to the lowest free cell). A board is row by row, top first. */

export type Seat = 0 | 1;
export type Cell = Seat | null;

export interface GridShape {
    readonly width: number;
    readonly height: number;
    /** How many in a row win. */
    readonly need: number;
    /** Whether a move names a column and the piece falls down it. */
    readonly gravity: boolean;
}

export const THREE: GridShape = { width: 3, height: 3, need: 3, gravity: false };
export const FOUR: GridShape = { width: 7, height: 6, need: 4, gravity: true };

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

export function legalMoves(board: readonly Cell[], shape: GridShape): number[] {
    const count = shape.gravity ? shape.width : board.length;
    return Array.from({ length: count }, (_, move) => move).filter(
        (move) => landing(board, shape, move) !== null
    );
}

/** The cells of a winning line, or null while nobody has one. */
export function winningLine(board: readonly Cell[], shape: GridShape): number[] | null {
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
