/**
 * Dots and boxes on a field of 5x5 boxes: draw one line a turn; closing a box
 * claims it and earns another turn. Lines 0..29 are the horizontal ones, row by
 * row, and 30..59 the vertical ones.
 */

import * as base from "./types";

const { EMPTY, otherSeat } = base;
export const DOTS_SIZE = 5;
const ACROSS = (DOTS_SIZE + 1) * DOTS_SIZE;
export const DOTS_LINES = ACROSS * 2;

export const lineAcross = (row: number, column: number) => row * DOTS_SIZE + column;
export const lineDown = (row: number, column: number) => ACROSS + row * (DOTS_SIZE + 1) + column;

/** Where a line sits: the dot it starts at, and which way it runs. */
export function lineAt(line: number): { row: number; column: number; across: boolean } {
    const across = line < ACROSS;
    const index = across ? line : line - ACROSS;
    const per = across ? DOTS_SIZE : DOTS_SIZE + 1;
    return { row: Math.floor(index / per), column: index % per, across };
}

/** The four lines around each box. */
export const BOX_LINES: readonly (readonly number[])[] = Array.from(
    { length: DOTS_SIZE * DOTS_SIZE },
    (_, box) => {
        const row = Math.floor(box / DOTS_SIZE);
        const column = box % DOTS_SIZE;
        return [
            lineAcross(row, column),
            lineAcross(row + 1, column),
            lineDown(row, column),
            lineDown(row, column + 1)
        ];
    }
);

export const drawnSides = (cells: readonly number[], box: number) =>
    BOX_LINES[box]!.filter((line) => cells[line] !== EMPTY).length;

export const claimed = (boxes: readonly number[], seat: base.Seat) =>
    boxes.filter((owner) => owner === seat).length;

/** How many boxes the other player could take, one after another, once `line`
 *  is drawn. */
export function givesAway(cells: readonly number[], line: number): number {
    const drawn = [...cells];
    drawn[line] = 0;
    let taken = 0;
    for (;;) {
        const box = BOX_LINES.findIndex((_, each) => drawnSides(drawn, each) === 3);
        if (box < 0) return taken;
        const last = BOX_LINES[box]!.find((each) => drawn[each] === EMPTY)!;
        // One line may close two boxes at once
        taken += BOX_LINES.filter(
            (lines, each) => lines.includes(last) && drawnSides(drawn, each) === 3
        ).length;
        drawn[last] = 0;
    }
}

export const dots: base.BoardRules = {
    depth: 2,
    start: (first) =>
        base.freshPosition(
            new Array<number>(DOTS_LINES).fill(EMPTY),
            first,
            new Array<number>(DOTS_SIZE * DOTS_SIZE).fill(EMPTY)
        ),
    moves: (position) =>
        position.winner === null
            ? position.cells.flatMap((owner, line) => (owner === EMPTY ? [line] : []))
            : [],
    apply(position, move): base.Position {
        const seat = position.turn;
        const cells = [...position.cells];
        const boxes = [...position.boxes];
        cells[move] = seat;
        const closed: number[] = [];
        for (const [box, lines] of BOX_LINES.entries()) {
            if (lines.includes(move) && boxes[box] === EMPTY && drawnSides(cells, box) === 4) {
                boxes[box] = seat;
                closed.push(box);
            }
        }
        const done = !cells.includes(EMPTY);
        return {
            ...position,
            cells,
            boxes,
            turn: closed.length ? seat : otherSeat(seat),
            ply: position.ply + 1,
            event: closed.length ? "box" : "place",
            changed: [move],
            removed: closed,
            winner: done ? base.higher(claimed(boxes, 0), claimed(boxes, 1)) : null
        };
    },
    evaluate: (position, seat) =>
        claimed(position.boxes, seat) - claimed(position.boxes, otherSeat(seat))
};
