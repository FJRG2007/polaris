/** Gomoku: 15x15 or 19x19, the first to line up five stones wins. Whether more
 *  than five, or a five shut in at both ends, counts is a house rule. */

import { choice, type RuleOptions } from "../rules/options";
import { EMPTY, freshPosition, otherSeat, type BoardRules, type Position, type Seat } from "./types";

export const GOMOKU_SIZE = 15;
export const GOMOKU_OPTIONS: RuleOptions = {
    size: choice("15", "19"),
    line: choice("free", "exact", "caro")
};

/** The side of a square board of `cells`. */
export const gomokuSide = (cells: readonly number[]) => Math.sqrt(cells.length);
/** How many of the best-looking cells the computer searches. */
const WIDTH = 8;
const WEIGHTS = [0, 1, 12, 150, 2000, 100_000] as const;
const DIRECTIONS = [
    [1, 0],
    [0, 1],
    [1, 1],
    [1, -1]
] as const;

/** Every run of five cells on a board of this side, and those through each cell. */
const BOARDS = new Map<number, { windows: number[][]; through: number[][][] }>();
function runs(size: number) {
    let found = BOARDS.get(size);
    if (found) return found;
    const windows: number[][] = [];
    for (let row = 0; row < size; row++) {
        for (let column = 0; column < size; column++) {
            for (const [dx, dy] of DIRECTIONS) {
                const endColumn = column + dx * 4;
                const endRow = row + dy * 4;
                if (endColumn >= size || endRow < 0 || endRow >= size) continue;
                windows.push(
                    Array.from(
                        { length: 5 },
                        (_, step) => (row + dy * step) * size + column + dx * step
                    )
                );
            }
        }
    }
    const through: number[][][] = Array.from({ length: size * size }, () => []);
    for (const window of windows) for (const cell of window) through[cell]!.push(window);
    found = { windows, through };
    BOARDS.set(size, found);
    return found;
}

/** The mover's winning line through `cell`, or none. */
function lineThrough(cells: readonly number[], cell: number, rule: unknown): number[] {
    const size = gomokuSide(cells);
    const owner = cells[cell]!;
    const column = cell % size;
    const row = Math.floor(cell / size);
    for (const [dx, dy] of DIRECTIONS) {
        const line = [cell];
        /** How many ends of the run a rival stone shuts. */
        let shut = 0;
        for (const way of [1, -1]) {
            for (let step = 1; ; step++) {
                const x = column + dx * step * way;
                const y = row + dy * step * way;
                if (x < 0 || x >= size || y < 0 || y >= size) break;
                const next = y * size + x;
                if (cells[next] !== owner) {
                    if (cells[next] !== EMPTY) shut++;
                    break;
                }
                if (way > 0) line.push(next);
                else line.unshift(next);
            }
        }
        if (line.length < 5) continue;
        if (rule === "exact" && line.length > 5) continue;
        if (rule === "caro" && line.length === 5 && shut === 2) continue;
        return line;
    }
    return [];
}

/** What `seat` gains or denies by playing on `cell`. */
function worth(cells: readonly number[], cell: number, seat: Seat): number {
    let total = 0;
    for (const window of runs(gomokuSide(cells)).through[cell]!) {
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
    const size = gomokuSide(cells);
    for (let cell = 0; cell < cells.length; cell++) {
        if (cells[cell] === EMPTY) continue;
        const column = cell % size;
        const row = Math.floor(cell / size);
        for (let y = Math.max(0, row - 1); y <= Math.min(size - 1, row + 1); y++) {
            for (let x = Math.max(0, column - 1); x <= Math.min(size - 1, column + 1); x++) {
                if (cells[y * size + x] === EMPTY) near.add(y * size + x);
            }
        }
    }
    if (near.size) return [...near];
    const center = Math.floor(cells.length / 2);
    return [cells[center] === EMPTY ? center : cells.indexOf(EMPTY)];
}

export const gomoku: BoardRules = {
    depth: 4,
    start(first, rules = {}) {
        const size = Number(rules.size ?? GOMOKU_SIZE);
        return freshPosition(new Array<number>(size * size).fill(EMPTY), first, [], rules);
    },
    moves: (position) =>
        position.winner === null
            ? position.cells.flatMap((owner, cell) => (owner === EMPTY ? [cell] : []))
            : [],
    apply(position, move): Position {
        const cells = [...position.cells];
        cells[move] = position.turn;
        const line = lineThrough(cells, move, position.rules.line);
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
        for (const window of runs(gomokuSide(position.cells)).windows) {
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
