/** Reversi on 8x8: a disc has to trap the other color, which turns over. House
 *  rules: the classic opening, where the players place the first four discs, and
 *  playing to end with the fewest. */

import * as base from "./types";
import { choice, toggle, type RuleOptions } from "../rules/options";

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

export const REVERSI_OPTIONS: RuleOptions = {
    opening: choice("set", "classic"),
    fewest: toggle(false)
};

const CENTER = [27, 28, 35, 36];
const placing = (position: base.Position) =>
    position.rules.opening === "classic" && position.ply < CENTER.length;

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
    start(first, rules = {}) {
        const cells = new Array<number>(SIZE * SIZE).fill(EMPTY);
        if (rules.opening === "classic") return base.freshPosition(cells, first, [], rules);
        const second = otherSeat(first);
        cells[27] = second;
        cells[36] = second;
        cells[28] = first;
        cells[35] = first;
        return base.freshPosition(cells, first, [], rules);
    },
    moves(position) {
        if (position.winner !== null) return [];
        if (placing(position)) return CENTER.filter((cell) => position.cells[cell] === EMPTY);
        return openCells(position.cells, position.turn);
    },
    apply(position, move): base.Position {
        const seat = position.turn;
        const cells = [...position.cells];
        const opening = placing(position);
        const turned = opening ? [] : flips(cells, move, seat);
        for (const cell of [move, ...turned]) cells[cell] = seat;
        const rival = otherSeat(seat);
        const answers =
            (opening && position.ply + 1 < CENTER.length) || openCells(cells, rival).length > 0;
        const again = !answers && openCells(cells, seat).length > 0;
        return {
            ...position,
            cells,
            turn: again ? seat : rival,
            skipped: again ? rival : null,
            ply: position.ply + 1,
            event: opening ? "place" : "flip",
            // The disc just played first, then the ones it turned over
            changed: [move, ...turned],
            winner:
                answers || again
                    ? null
                    : position.rules.fewest === true
                      ? base.higher(discs(cells, 1), discs(cells, 0))
                      : base.higher(discs(cells, 0), discs(cells, 1))
        };
    },
    evaluate(position, seat) {
        const sign = position.rules.fewest === true ? -1 : 1;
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
            return sign * (total + (discs(position.cells, seat) - discs(position.cells, rival)) * 20);
        const mobility =
            openCells(position.cells, seat).length - openCells(position.cells, rival).length;
        return sign * total + mobility * 8;
    }
};
