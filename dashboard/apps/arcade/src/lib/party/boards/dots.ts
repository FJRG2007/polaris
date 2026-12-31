/**
 * Dots and boxes: draw one line a turn; closing a box claims it and, as a house
 * rule, earns another turn. On a field of n by n boxes the horizontal lines come
 * first, row by row, and then the vertical ones.
 */

import * as base from "./types";
import { bounded, choice, toggle, type RuleOptions } from "../rules/options";

const { EMPTY, otherSeat } = base;
export const DOTS_SIZE = 5;
/** A line of the border drawn before the game, which is nobody's. */
export const BORDER = 2;

export const DOTS_OPTIONS: RuleOptions = {
    extraTurn: toggle(true),
    /** 0 is no limit. */
    maxExtra: bounded(0, 5, 0, "extraTurn"),
    size: choice("5", "3", "4", "6", "8"),
    border: toggle(false)
};

export const lineCount = (size: number) => 2 * size * (size + 1);
/** The side of the field these lines belong to. */
export const dotsSide = (cells: readonly number[]) => (Math.sqrt(1 + 2 * cells.length) - 1) / 2;

export const lineAcross = (row: number, column: number, size = DOTS_SIZE) => row * size + column;
export const lineDown = (row: number, column: number, size = DOTS_SIZE) =>
    (size + 1) * size + row * (size + 1) + column;

/** Where a line sits: the dot it starts at, and which way it runs. */
export function lineAt(line: number, size = DOTS_SIZE) {
    const first = (size + 1) * size;
    const across = line < first;
    const index = across ? line : line - first;
    const per = across ? size : size + 1;
    return { row: Math.floor(index / per), column: index % per, across };
}

const FIELDS = new Map<number, readonly (readonly number[])[]>();

/** The four lines around each box. */
export function boxLines(size: number): readonly (readonly number[])[] {
    let found = FIELDS.get(size);
    if (!found) {
        found = Array.from({ length: size * size }, (_, box) => {
            const row = Math.floor(box / size);
            const column = box % size;
            return [
                lineAcross(row, column, size),
                lineAcross(row + 1, column, size),
                lineDown(row, column, size),
                lineDown(row, column + 1, size)
            ];
        });
        FIELDS.set(size, found);
    }
    return found;
}

export const drawnSides = (cells: readonly number[], box: number) =>
    boxLines(dotsSide(cells))[box]!.filter((line) => cells[line] !== EMPTY).length;

export const claimed = (boxes: readonly number[], seat: base.Seat) =>
    boxes.filter((owner) => owner === seat).length;

/** How many boxes the other player could take, one after another, once `line`
 *  is drawn. */
export function givesAway(cells: readonly number[], line: number): number {
    const drawn = [...cells];
    drawn[line] = 0;
    const boxes = boxLines(dotsSide(cells));
    let taken = 0;
    for (;;) {
        const box = boxes.findIndex((_, each) => drawnSides(drawn, each) === 3);
        if (box < 0) return taken;
        const last = boxes[box]!.find((each) => drawn[each] === EMPTY)!;
        // One line may close two boxes at once
        taken += boxes.filter(
            (lines, each) => lines.includes(last) && drawnSides(drawn, each) === 3
        ).length;
        drawn[last] = 0;
    }
}

export const dots: base.BoardRules = {
    depth: 2,
    start(first, rules = {}) {
        const size = Number(rules.size ?? DOTS_SIZE);
        const cells = Array.from({ length: lineCount(size) }, (_, line) => {
            if (rules.border !== true) return EMPTY;
            const { row, column, across } = lineAt(line, size);
            const edge = across ? row : column;
            return edge === 0 || edge === size ? BORDER : EMPTY;
        });
        const boxes = new Array<number>(size * size).fill(EMPTY);
        return base.freshPosition(cells, first, boxes, rules);
    },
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
        for (const [box, lines] of boxLines(dotsSide(cells)).entries()) {
            if (lines.includes(move) && boxes[box] === EMPTY && drawnSides(cells, box) === 4) {
                boxes[box] = seat;
                closed.push(box);
            }
        }
        const done = !cells.includes(EMPTY);
        const limit = Number(position.rules.maxExtra ?? 0);
        const again =
            closed.length > 0 &&
            position.rules.extraTurn !== false &&
            (limit === 0 || position.streak < limit);
        return {
            ...position,
            cells,
            boxes,
            turn: again ? seat : otherSeat(seat),
            streak: again ? position.streak + 1 : 0,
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
