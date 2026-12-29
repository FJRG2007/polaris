/**
 * English draughts on 8x8: men move forward, a jump is compulsory and is played
 * one hop at a time, and a man reaching the far side is crowned, which ends the
 * turn. Whoever cannot move loses; 80 half-moves with no capture and no man
 * moved is a draw. A move is `from * 64 + to`.
 */

import * as base from "./types";

const { EMPTY, otherSeat } = base;
const SIZE = 8;
export const QUIET_LIMIT = 80;
const DIAGONALS = [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1]
] as const;

export const ownerOf = (piece: number): base.Seat | null =>
    piece === EMPTY ? null : ((piece % 2) as base.Seat);
export const isKing = (piece: number) => piece >= 2;
export const moveFrom = (move: number) => Math.floor(move / 64);
export const moveTo = (move: number) => move % 64;
export const isJump = (move: number) =>
    Math.abs(Math.floor(moveFrom(move) / SIZE) - Math.floor(moveTo(move) / SIZE)) === 2;

/** The steps and jumps of the piece on `from`. Seat 0 plays up the board. */
function reach(cells: readonly number[], from: number): { steps: number[]; jumps: number[] } {
    const piece = cells[from]!;
    const seat = ownerOf(piece);
    const steps: number[] = [];
    const jumps: number[] = [];
    if (seat === null) return { steps, jumps };
    const column = from % SIZE;
    const row = Math.floor(from / SIZE);
    for (const [dx, dy] of DIAGONALS) {
        if (!isKing(piece) && dy !== (seat === 0 ? -1 : 1)) continue;
        const x = column + dx;
        const y = row + dy;
        if (x < 0 || x >= SIZE || y < 0 || y >= SIZE) continue;
        const near = y * SIZE + x;
        if (cells[near] === EMPTY) steps.push(from * 64 + near);
        else if (ownerOf(cells[near]!) !== seat) {
            const farX = x + dx;
            const farY = y + dy;
            if (farX < 0 || farX >= SIZE || farY < 0 || farY >= SIZE) continue;
            if (cells[farY * SIZE + farX] === EMPTY) jumps.push(from * 64 + farY * SIZE + farX);
        }
    }
    return { steps, jumps };
}

function movesFor(cells: readonly number[], seat: base.Seat, chain: number | null): number[] {
    if (chain !== null) return reach(cells, chain).jumps;
    const steps: number[] = [];
    const jumps: number[] = [];
    for (const [cell, piece] of cells.entries()) {
        if (ownerOf(piece) !== seat) continue;
        const found = reach(cells, cell);
        steps.push(...found.steps);
        jumps.push(...found.jumps);
    }
    return jumps.length ? jumps : steps;
}

export const checkers: base.BoardRules = {
    depth: 6,
    start(first) {
        const cells = Array.from({ length: SIZE * SIZE }, (_, cell) => {
            const row = Math.floor(cell / SIZE);
            if ((row + (cell % SIZE)) % 2 === 0) return EMPTY;
            return row < 3 ? 1 : row > 4 ? 0 : EMPTY;
        });
        return base.freshPosition(cells, first);
    },
    moves: (position) =>
        position.winner === null ? movesFor(position.cells, position.turn, position.chain) : [],
    apply(position, move): base.Position {
        const seat = position.turn;
        const from = moveFrom(move);
        const to = moveTo(move);
        const cells = [...position.cells];
        const piece = cells[from]!;
        const jumped = isJump(move) ? (from + to) / 2 : null;
        cells[from] = EMPTY;
        if (jumped !== null) cells[jumped] = EMPTY;
        const crowned = !isKing(piece) && Math.floor(to / SIZE) === (seat === 0 ? 0 : SIZE - 1);
        cells[to] = crowned ? piece + 2 : piece;
        const again = jumped !== null && !crowned && reach(cells, to).jumps.length > 0;
        const quiet = jumped === null && isKing(piece) ? position.quiet + 1 : 0;
        const turn = again ? seat : otherSeat(seat);
        const stuck = !again && movesFor(cells, turn, null).length === 0;
        return {
            ...position,
            cells,
            turn,
            chain: again ? to : null,
            quiet,
            ply: position.ply + 1,
            event: jumped === null ? "move" : "capture",
            changed: [to],
            removed: jumped === null ? [] : [jumped],
            from,
            winner: stuck ? seat : quiet >= QUIET_LIMIT ? "draw" : null
        };
    },
    evaluate(position, seat) {
        let total = 0;
        for (const [cell, piece] of position.cells.entries()) {
            const owner = ownerOf(piece);
            if (owner === null) continue;
            const row = Math.floor(cell / SIZE);
            const ahead = owner === 0 ? SIZE - 1 - row : row;
            const column = cell % SIZE;
            const value = isKing(piece)
                ? 170 + (column > 1 && column < 6 && row > 1 && row < 6 ? 10 : 0)
                : 100 + ahead * 4 + (ahead === 0 ? 12 : 0);
            total += owner === seat ? value : -value;
        }
        return total;
    }
};
