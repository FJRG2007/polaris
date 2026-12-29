/** Gomoku: 15x15, the first to line up five or more stones wins. */

import { EMPTY, freshPosition, otherSeat, type BoardRules, type Position, type Seat } from "./types";

export const GOMOKU_SIZE = 15;
const CELLS = GOMOKU_SIZE * GOMOKU_SIZE;
/** How many of the best-looking cells the computer searches. */
const WIDTH = 8;
const WEIGHTS = [0, 1, 12, 150, 2000, 100_000] as const;
const DIRECTIONS = [
    [1, 0],
    [0, 1],
    [1, 1],
    [1, -1]
] as const;

/** Every run of five cells on the board, and those through each cell. */
const WINDOWS: number[][] = [];
for (let row = 0; row < GOMOKU_SIZE; row++) {
    for (let column = 0; column < GOMOKU_SIZE; column++) {
        for (const [dx, dy] of DIRECTIONS) {
            const endColumn = column + dx * 4;
            const endRow = row + dy * 4;
            if (endColumn >= GOMOKU_SIZE || endRow < 0 || endRow >= GOMOKU_SIZE) continue;
            WINDOWS.push(
                Array.from(
                    { length: 5 },
                    (_, step) => (row + dy * step) * GOMOKU_SIZE + column + dx * step
                )
            );
        }
    }
}
const THROUGH: number[][][] = Array.from({ length: CELLS }, () => []);
for (const window of WINDOWS) for (const cell of window) THROUGH[cell]!.push(window);

/** The whole line of the mover through `cell`, where it is five or longer. */
function lineThrough(cells: readonly number[], cell: number): number[] {
    const owner = cells[cell];
    const column = cell % GOMOKU_SIZE;
    const row = Math.floor(cell / GOMOKU_SIZE);
    for (const [dx, dy] of DIRECTIONS) {
        const line = [cell];
        for (const way of [1, -1]) {
            for (let step = 1; ; step++) {
                const x = column + dx * step * way;
                const y = row + dy * step * way;
                if (x < 0 || x >= GOMOKU_SIZE || y < 0 || y >= GOMOKU_SIZE) break;
                const next = y * GOMOKU_SIZE + x;
                if (cells[next] !== owner) break;
                if (way > 0) line.push(next);
                else line.unshift(next);
            }
        }
        if (line.length >= 5) return line;
    }
    return [];
}

/** What `seat` gains or denies by playing on `cell`. */
function worth(cells: readonly number[], cell: number, seat: Seat): number {
    let total = 0;
    for (const window of THROUGH[cell]!) {
        let mine = 0;
        let theirs = 0;
        for (const each of window) {
            const owner = cells[each];
            if (owner === seat) mine++;
            else if (owner !== EMPTY) theirs++;
        }
        if (!theirs) total += WEIGHTS[mine + 1]! * 1.1;
        if (!mine) total += WEIGHTS[theirs + 1]!;
    }
    return total;
}

/** The empty cells next to a stone, or the center of an empty board. */
export function nearCells(cells: readonly number[]): number[] {
    const near = new Set<number>();
    for (let cell = 0; cell < CELLS; cell++) {
        if (cells[cell] === EMPTY) continue;
        const column = cell % GOMOKU_SIZE;
        const row = Math.floor(cell / GOMOKU_SIZE);
        for (let y = Math.max(0, row - 1); y <= Math.min(GOMOKU_SIZE - 1, row + 1); y++) {
            for (let x = Math.max(0, column - 1); x <= Math.min(GOMOKU_SIZE - 1, column + 1); x++) {
                if (cells[y * GOMOKU_SIZE + x] === EMPTY) near.add(y * GOMOKU_SIZE + x);
            }
        }
    }
    if (near.size) return [...near];
    const center = Math.floor(CELLS / 2);
    return [cells[center] === EMPTY ? center : cells.indexOf(EMPTY)];
}

export const gomoku: BoardRules = {
    depth: 4,
    start: (first) => freshPosition(new Array<number>(CELLS).fill(EMPTY), first),
    moves: (position) =>
        position.winner === null
            ? position.cells.flatMap((owner, cell) => (owner === EMPTY ? [cell] : []))
            : [],
    apply(position, move): Position {
        const cells = [...position.cells];
        cells[move] = position.turn;
        const line = lineThrough(cells, move);
        const full = !cells.includes(EMPTY);
        return {
            ...position,
            cells,
            turn: otherSeat(position.turn),
            ply: position.ply + 1,
            event: "place",
            changed: [move],
            winner: line.length ? position.turn : full ? "draw" : null,
            line
        };
    },
    evaluate(position, seat) {
        let total = 0;
        // Whoever is to move is a stone ahead of what the board shows
        const own = position.turn === seat ? 4 : 1;
        const rival = position.turn === seat ? 1 : 4;
        for (const window of WINDOWS) {
            let mine = 0;
            let theirs = 0;
            for (const cell of window) {
                const owner = position.cells[cell];
                if (owner === seat) mine++;
                else if (owner !== EMPTY) theirs++;
            }
            if (!theirs) total += WEIGHTS[mine]! * own;
            else if (!mine) total -= WEIGHTS[theirs]! * rival;
        }
        return total;
    },
    candidates(position) {
        return nearCells(position.cells)
            .map((cell) => ({ cell, value: worth(position.cells, cell, position.turn) }))
            .sort((a, b) => b.value - a.value)
            .slice(0, WIDTH)
            .map((each) => each.cell);
    }
};
