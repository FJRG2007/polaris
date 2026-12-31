/**
 * Mancala by the Kalah rules: six pits a side with four stones, and a store.
 * Pits 0..5 and store 6 are the first seat's, pits 7..12 and store 13 the
 * second's. A move is the pit sown from.
 */

import * as base from "./types";
import { bounded, choice, toggle, type RuleOptions } from "../rules/options";

const { otherSeat } = base;
export const PITS = 6;
const HOLES = 14;
export const storeOf = (seat: base.Seat) => (seat === 0 ? 6 : 13);
export const pitsOf = (seat: base.Seat) =>
    Array.from({ length: PITS }, (_, pit) => (seat === 0 ? pit : pit + 7));

export const MANCALA_OPTIONS: RuleOptions = {
    stones: bounded(3, 6, 4),
    /** Capture from your empty pit even when the pit across holds nothing. */
    emptyCapture: toggle(false),
    /** Who takes the stones left on the board when one side runs out. */
    leftovers: choice("owner", "finisher")
};

export const mancala: base.BoardRules = {
    depth: 8,
    start(first, rules = {}) {
        const stones = Number(rules.stones ?? 4);
        const cells = Array.from({ length: HOLES }, (_, hole) => (hole % 7 === 6 ? 0 : stones));
        return base.freshPosition(cells, first, [], rules);
    },
    moves: (position) =>
        position.winner === null
            ? pitsOf(position.turn).filter((pit) => position.cells[pit]! > 0)
            : [],
    apply(position, move): base.Position {
        const seat = position.turn;
        const cells = [...position.cells];
        const barred = storeOf(otherSeat(seat));
        const changed: number[] = [];
        let stones = cells[move]!;
        let hole = move;
        cells[move] = 0;
        while (stones > 0) {
            hole = (hole + 1) % HOLES;
            if (hole === barred) continue;
            cells[hole]!++;
            stones--;
            if (!changed.includes(hole)) changed.push(hole);
        }
        const removed: number[] = [];
        const opposite = 12 - hole;
        const takes = position.rules.emptyCapture === true || (cells[opposite] ?? 0) > 0;
        if (pitsOf(seat).includes(hole) && cells[hole] === 1 && takes) {
            cells[storeOf(seat)]! += cells[opposite]! + 1;
            removed.push(hole, opposite);
            cells[hole] = 0;
            cells[opposite] = 0;
        }
        const over = ([0, 1] as const).some((side) => pitsOf(side).every((pit) => !cells[pit]));
        if (over) {
            const finisher = pitsOf(0).every((pit) => !cells[pit]) ? 0 : 1;
            for (const side of [0, 1] as const) {
                const taker = position.rules.leftovers === "finisher" ? finisher : side;
                for (const pit of pitsOf(side)) {
                    cells[storeOf(taker)]! += cells[pit]!;
                    cells[pit] = 0;
                }
            }
        }
        return {
            ...position,
            cells,
            turn: hole === storeOf(seat) ? seat : otherSeat(seat),
            ply: position.ply + 1,
            event: removed.length ? "capture" : "sow",
            changed,
            removed,
            from: move,
            winner: over ? base.higher(cells[6]!, cells[13]!) : null
        };
    },
    evaluate(position, seat) {
        const rival = otherSeat(seat);
        const side = (who: base.Seat) =>
            pitsOf(who).reduce((sum, pit) => sum + position.cells[pit]!, 0);
        return (
            (position.cells[storeOf(seat)]! - position.cells[storeOf(rival)]!) * 10 +
            (side(seat) - side(rival))
        );
    }
};
