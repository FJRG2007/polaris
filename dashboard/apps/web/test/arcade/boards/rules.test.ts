/** The rules of the five board classics, position by position. */

import { describe, expect, it } from "vitest";
import * as dots from "../../../../arcade/src/lib/party/boards/dots";
import * as base from "../../../../arcade/src/lib/party/boards/types";
import { flips } from "../../../../arcade/src/lib/party/boards/reversi";
import { storeOf } from "../../../../arcade/src/lib/party/boards/mancala";
import { playMove, RULES } from "../../../../arcade/src/lib/party/boards/rules";

const E = base.EMPTY;

/** A board of `size` cells, empty but for those given. */
function holding(size: number, pieces: Record<number, number>): number[] {
    return Array.from({ length: size }, (_, cell) => pieces[cell] ?? E);
}
const at = (cells: number[], turn: base.Seat = 0, boxes: number[] = []) =>
    base.freshPosition(cells, turn, boxes);

describe("gomoku", () => {
    const five = (cells: number[]) =>
        playMove("gomoku", at(holding(225, Object.fromEntries(cells.map((c) => [c, 0])))), 4);

    it("starts empty and takes any free crossing once", () => {
        const start = RULES.gomoku.start(1);
        expect(RULES.gomoku.moves(start)).toHaveLength(225);
        const next = playMove("gomoku", start, 112)!;
        expect(next.cells[112]).toBe(1);
        expect(next.turn).toBe(0);
        expect(playMove("gomoku", next, 112)).toBeNull();
        expect(playMove("gomoku", next, 225)).toBeNull();
    });

    it("wins with five, across and along a diagonal, and not with four", () => {
        expect(five([0, 1, 2, 3])!.winner).toBe(0);
        expect(five([0, 1, 2, 3])!.line).toEqual([0, 1, 2, 3, 4]);
        expect(five([18, 32, 46, 60])!.winner).toBe(0);
        expect(five([1, 2, 3])!.winner).toBeNull();
        // Over five counts too
        expect(five([2, 3, 5, 6, 7])!.line.length).toBeGreaterThanOrEqual(5);
    });

    it("does not wrap a line around an edge", () => {
        const position = at(holding(225, { 11: 0, 12: 0, 13: 0, 14: 0 }));
        expect(playMove("gomoku", position, 15)!.winner).toBeNull();
    });
});

describe("reversi", () => {
    it("opens with four discs and four moves", () => {
        const start = RULES.reversi.start(0);
        expect(start.cells.filter((c) => c !== E)).toHaveLength(4);
        expect(RULES.reversi.moves(start).sort((a, b) => a - b)).toEqual([19, 26, 37, 44]);
    });

    it("turns over every trapped line and nothing else", () => {
        const next = playMove("reversi", RULES.reversi.start(0), 19)!;
        expect(next.cells[19]).toBe(0);
        expect(next.cells[27]).toBe(0);
        expect(next.changed).toEqual([19, 27]);
        expect(next.turn).toBe(1);
        expect(flips(next.cells, 0, 1)).toEqual([]);
        expect(playMove("reversi", next, 19)).toBeNull();
    });

    it("passes a player with no move over", () => {
        // Seat 0 takes one of two rows; seat 1 is left with nothing to trap
        const cells = holding(64, { 0: 0, 1: 1, 16: 0, 17: 1 });
        const next = playMove("reversi", at(cells), 2)!;
        expect(next.turn).toBe(0);
        expect(next.skipped).toBe(1);
        expect(next.winner).toBeNull();
    });

    it("ends when neither can move and counts the discs", () => {
        const next = playMove("reversi", at(holding(64, { 0: 0, 1: 1 })), 2)!;
        expect(next.winner).toBe(0);
        expect(RULES.reversi.moves(next)).toEqual([]);
    });
});

describe("checkers", () => {
    const move = (from: number, to: number) => from * 64 + to;

    it("opens with twelve men a side and seven steps", () => {
        const start = RULES.checkers.start(0);
        expect(start.cells.filter((c) => c === 0)).toHaveLength(12);
        expect(start.cells.filter((c) => c === 1)).toHaveLength(12);
        expect(RULES.checkers.moves(start)).toHaveLength(7);
    });

    it("moves a man forward only", () => {
        const position = at(holding(64, { 42: 0, 1: 1 }));
        expect(RULES.checkers.moves(position).sort()).toEqual([move(42, 33), move(42, 35)].sort());
    });

    it("makes a jump compulsory", () => {
        const position = at(holding(64, { 42: 0, 40: 0, 33: 1, 1: 1 }));
        expect(RULES.checkers.moves(position).sort()).toEqual([move(40, 26), move(42, 24)].sort());
        const next = playMove("checkers", position, move(42, 24))!;
        expect(next.cells[33]).toBe(E);
        expect(next.removed).toEqual([33]);
        expect(next.event).toBe("capture");
        expect(next.turn).toBe(1);
    });

    it("goes on jumping with the same piece, one hop at a time", () => {
        const position = at(holding(64, { 56: 0, 62: 0, 49: 1, 35: 1, 1: 1 }));
        const first = playMove("checkers", position, move(56, 42))!;
        expect(first.turn).toBe(0);
        expect(first.chain).toBe(42);
        expect(RULES.checkers.moves(first)).toEqual([move(42, 28)]);
        expect(playMove("checkers", first, move(62, 55))).toBeNull();
        expect(playMove("checkers", first, move(42, 28))!.turn).toBe(1);
    });

    it("crowns a man on the far side, ending the turn, and lets a king go back", () => {
        // Another man of seat 1 stands where the new king could jump it at once
        const position = at(holding(64, { 17: 0, 10: 1, 12: 1, 63: 1 }));
        const next = playMove("checkers", position, move(17, 3))!;
        expect(next.cells[3]).toBe(2);
        expect(next.turn).toBe(1);
        expect(next.chain).toBeNull();
        const back = at(next.cells.slice(), 0);
        expect(RULES.checkers.moves(back)).toContain(move(3, 21));
    });

    it("is won by leaving the other side without a move", () => {
        const next = playMove("checkers", at(holding(64, { 42: 0, 33: 1 })), move(42, 24))!;
        expect(next.winner).toBe(0);
    });

    it("is drawn after forty quiet moves each", () => {
        const position = { ...at(holding(64, { 56: 2, 7: 3 })), quiet: 79 };
        expect(playMove("checkers", position, move(56, 49))!.winner).toBe("draw");
    });
});

describe("dots and boxes", () => {
    const boxes = new Array<number>(25).fill(E);
    const empty = () => new Array<number>(60).fill(E);

    it("offers sixty lines and passes the turn after a plain one", () => {
        const start = RULES.dots.start(0);
        expect(RULES.dots.moves(start)).toHaveLength(60);
        const next = playMove("dots", start, 0)!;
        expect(next.turn).toBe(1);
        expect(next.event).toBe("place");
        expect(playMove("dots", next, 0)).toBeNull();
    });

    it("claims a closed box and plays again, two at once included", () => {
        const cells = empty();
        // Two neighbor boxes, each missing the line between them
        for (const line of [0, 1, 5, 6, dots.lineDown(0, 0), dots.lineDown(0, 2)]) cells[line] = 1;
        const next = playMove("dots", at(cells, 0, boxes), dots.lineDown(0, 1))!;
        expect(next.boxes[0]).toBe(0);
        expect(next.boxes[1]).toBe(0);
        expect(next.removed).toEqual([0, 1]);
        expect(next.turn).toBe(0);
        expect(next.event).toBe("box");
    });

    it("ends with the last line and counts the boxes", () => {
        const cells = new Array<number>(60).fill(0);
        cells[0] = E;
        const taken = Array.from({ length: 25 }, (_, box) => (box ? 1 : E));
        const next = playMove("dots", at(cells, 0, taken), 0)!;
        expect(next.winner).toBe(1);
    });

    it("measures what a line would hand over", () => {
        const cells = empty();
        for (const line of [0, 5]) cells[line] = 1;
        expect(dots.givesAway(cells, dots.lineDown(0, 0))).toBe(1);
        expect(dots.givesAway(empty(), 0)).toBe(0);
    });
});

describe("mancala", () => {
    const tray = (counts: number[], turn: base.Seat = 0) => base.freshPosition(counts, turn);

    it("sows counterclockwise and plays again on reaching the store", () => {
        const next = playMove("mancala", RULES.mancala.start(0), 2)!;
        expect(next.cells.slice(0, 7)).toEqual([4, 4, 0, 5, 5, 5, 1]);
        expect(next.turn).toBe(0);
        expect(next.event).toBe("sow");
    });

    it("skips the other store", () => {
        const next = playMove("mancala", tray([1, 0, 0, 0, 0, 8, 0, 4, 4, 4, 4, 4, 4, 0]), 5)!;
        expect(next.cells[13]).toBe(0);
        expect(next.cells[0]).toBe(2);
    });

    it("captures the stones across from an empty pit of one's own", () => {
        const next = playMove("mancala", tray([1, 0, 4, 0, 0, 0, 0, 4, 4, 4, 4, 5, 4, 0]), 0)!;
        expect(next.cells[storeOf(0)]).toBe(6);
        expect(next.cells[1]).toBe(0);
        expect(next.cells[11]).toBe(0);
        expect(next.event).toBe("capture");
        expect(next.turn).toBe(1);
    });

    it("leaves a lone stone where nothing is across", () => {
        const next = playMove("mancala", tray([1, 0, 4, 0, 0, 0, 0, 4, 4, 4, 4, 0, 4, 0]), 0)!;
        expect(next.cells[1]).toBe(1);
        expect(next.removed).toEqual([]);
    });

    it("ends when a side is empty, and each keeps their own stones", () => {
        const next = playMove("mancala", tray([0, 0, 0, 0, 0, 1, 20, 3, 0, 0, 0, 0, 0, 24]), 5)!;
        expect(next.cells[6]).toBe(21);
        expect(next.cells[13]).toBe(27);
        expect(next.winner).toBe(1);
        expect(RULES.mancala.moves(next)).toEqual([]);
    });

    it("keeps all forty-eight stones on the board", () => {
        let position = RULES.mancala.start(0);
        for (let turn = 0; turn < 200 && position.winner === null; turn++) {
            const moves = RULES.mancala.moves(position);
            position = playMove("mancala", position, moves[turn % moves.length]!)!;
            expect(position.cells.reduce((sum, count) => sum + count, 0)).toBe(48);
        }
        expect(position.winner).not.toBeNull();
    });
});
