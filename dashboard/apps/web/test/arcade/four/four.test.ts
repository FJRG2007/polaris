import { describe, expect, it } from "vitest";
import { gridMove } from "../../../../arcade/src/lib/party/ai";
import * as grid from "../../../../arcade/src/lib/party/rules/grid";

function drop(columns: number[]): grid.Cell[] {
    const board = grid.emptyBoard(grid.FOUR);
    columns.forEach((column, turn) => {
        board[grid.landing(board, grid.FOUR, column)!] = (turn % 2) as grid.Seat;
    });
    return board;
}

describe("four in a row", () => {
    it("drops a piece to the lowest free cell of its column", () => {
        const board = grid.emptyBoard(grid.FOUR);
        expect(grid.landing(board, grid.FOUR, 0)).toBe(35);
        expect(grid.landing(drop([0]), grid.FOUR, 0)).toBe(28);
    });

    it("refuses a full column and a column off the board", () => {
        const board = drop([0, 0, 0, 0, 0, 0]);
        expect(grid.landing(board, grid.FOUR, 0)).toBeNull();
        expect(grid.landing(board, grid.FOUR, 7)).toBeNull();
        expect(grid.landing(board, grid.FOUR, -1)).toBeNull();
        expect(grid.legalMoves(board, grid.FOUR)).toEqual([1, 2, 3, 4, 5, 6]);
    });

    it("finds four across, down and along both diagonals", () => {
        expect(grid.winningLine(drop([0, 0, 1, 1, 2, 2, 3]), grid.FOUR)).not.toBeNull();
        expect(grid.winningLine(drop([0, 1, 0, 1, 0, 1, 0]), grid.FOUR)).not.toBeNull();
        const rising = drop([0, 1, 1, 2, 2, 3, 2, 3, 3, 6, 3]);
        expect(grid.winningLine(rising, grid.FOUR)).not.toBeNull();
        const falling = drop([6, 5, 5, 4, 4, 3, 4, 3, 3, 0, 3]);
        expect(grid.winningLine(falling, grid.FOUR)).not.toBeNull();
        expect(grid.winningLine(drop([0, 0, 1, 1, 2, 2]), grid.FOUR)).toBeNull();
    });

    it("has a computer that takes its win and blocks the other's", () => {
        for (const level of ["easy", "hard"] as const) {
            expect(gridMove(drop([0, 6, 0, 6, 0]), grid.FOUR, 1, level)).toBe(0);
            expect(gridMove(drop([6, 1, 0, 1, 0, 1]), grid.FOUR, 1, level)).toBe(1);
        }
    });

    it("answers from an empty board with a legal move", () => {
        const move = gridMove(grid.emptyBoard(grid.FOUR), grid.FOUR, 0, "hard");
        expect(move).toBeGreaterThanOrEqual(0);
        expect(move).toBeLessThan(7);
    });
});
