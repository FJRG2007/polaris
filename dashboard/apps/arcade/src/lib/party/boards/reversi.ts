/** Reversi on 8x8: a disc has to trap the other color, which turns over. */

import * as base from "./types";

const { EMPTY, otherSeat } = base;
const SIZE = 8;
const DIRECTIONS = [-1, 0, 1].flatMap((dx) =>
    [-1, 0, 1].filter((dy) => dx || dy).map((dy) => [dx, dy] as const)
);

/** Corners are worth holding; the squares that give them away are not. */
const QUARTER = [
    [120, -20, 20, 5],
    [-20, -40, -5, -5],
    [20, -5, 15, 3],
    [5, -5, 3, 3]
];
const mirror = (index: number) => (index < 4 ? index : SIZE - 1 - index);
const WEIGHTS = Array.from(
    { length: SIZE * SIZE },
    (_, cell) => QUARTER[mirror(Math.floor(cell / SIZE))]![mirror(cell % SIZE)]!
);

/** The discs that playing `cell` as `seat` would turn over. */
export function flips(cells: readonly number[], cell: number, seat: base.Seat): number[] {
    if (cells[cell] !== EMPTY) return [];
    const turned: number[] = [];
    for (const [dx, dy] of DIRECTIONS) {
        const run: number[] = [];
        let x = (cell % SIZE) + dx;
        let y = Math.floor(cell / SIZE) + dy;
        while (x >= 0 && x < SIZE && y >= 0 && y < SIZE && cells[y * SIZE + x] === otherSeat(seat)) {
            run.push(y * SIZE + x);
            x += dx;
            y += dy;
        }
        if (run.length && x >= 0 && x < SIZE && y >= 0 && y < SIZE && cells[y * SIZE + x] === seat)
            turned.push(...run);
    }
    return turned;
}

const openCells = (cells: readonly number[], seat: base.Seat) =>
    cells.flatMap((_, cell) => (flips(cells, cell, seat).length ? [cell] : []));

export const discs = (cells: readonly number[], seat: base.Seat) =>
    cells.filter((owner) => owner === seat).length;

export const reversi: base.BoardRules = {
    depth: 4,
    start(first) {
        const cells = new Array<number>(SIZE * SIZE).fill(EMPTY);
        const second = otherSeat(first);
        cells[27] = second;
        cells[36] = second;
        cells[28] = first;
        cells[35] = first;
        return base.freshPosition(cells, first);
    },
    moves: (position) =>
        position.winner === null ? openCells(position.cells, position.turn) : [],
    apply(position, move): base.Position {
        const seat = position.turn;
        const cells = [...position.cells];
        const turned = flips(cells, move, seat);
        for (const cell of [move, ...turned]) cells[cell] = seat;
        const rival = otherSeat(seat);
        const answers = openCells(cells, rival).length > 0;
        const again = !answers && openCells(cells, seat).length > 0;
        return {
            ...position,
            cells,
            turn: again ? seat : rival,
            skipped: again ? rival : null,
            ply: position.ply + 1,
            event: "flip",
            // The disc just played first, then the ones it turned over
            changed: [move, ...turned],
            winner: answers || again ? null : base.higher(discs(cells, 0), discs(cells, 1))
        };
    },
    evaluate(position, seat) {
        const rival = otherSeat(seat);
        let total = 0;
        let empty = 0;
        for (const [cell, owner] of position.cells.entries()) {
            if (owner === seat) total += WEIGHTS[cell]!;
            else if (owner === rival) total -= WEIGHTS[cell]!;
            else empty++;
        }
        // Near the end only the count matters; before it, having moves does
        if (empty < 10)
            return total + (discs(position.cells, seat) - discs(position.cells, rival)) * 20;
        const mobility =
            openCells(position.cells, seat).length - openCells(position.cells, rival).length;
        return total + mobility * 8;
    }
};
