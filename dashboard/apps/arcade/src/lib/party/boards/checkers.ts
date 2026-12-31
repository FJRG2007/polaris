/**
 * Checkers on 8x8, English draughts unless a house rule says otherwise: men move
 * forward, a jump is compulsory and is played one hop at a time, and a man reaching the far side is crowned, which ends the
 * turn. Whoever cannot move loses; 80 half-moves with no capture and no man
 * moved is a draw. A move is `from * 64 + to`.
 */

import * as base from "./types";
import { toggle, type HouseRules, type RuleOptions } from "../rules/options";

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
export const CHECKERS_OPTIONS: RuleOptions = {
    forcedCapture: toggle(true),
    flyingKings: toggle(false),
    backwardCapture: toggle(false),
    giveaway: toggle(false)
};

/** The piece a move takes, or null for a step. */
export function takenBy(cells: readonly number[], move: number): number | null {
    const from = moveFrom(move);
    const to = moveTo(move);
    const dx = Math.sign((to % SIZE) - (from % SIZE));
    const dy = Math.sign(Math.floor(to / SIZE) - Math.floor(from / SIZE));
    const step = dy * SIZE + dx;
    for (let cell = from + step; cell !== to; cell += step)
        if (cells[cell] !== EMPTY) return cell;
    return null;
}
export const isJump = (cells: readonly number[], move: number) => takenBy(cells, move) !== null;

/** The steps and jumps of the piece on `from`. Seat 0 plays up the board. */
function reach(
    cells: readonly number[],
    from: number,
    rules: HouseRules
): { steps: number[]; jumps: number[] } {
    const piece = cells[from]!;
    const seat = ownerOf(piece);
    const steps: number[] = [];
    const jumps: number[] = [];
    if (seat === null) return { steps, jumps };
    const king = isKing(piece);
    const flies = king && rules.flyingKings === true;
    for (const [dx, dy] of DIAGONALS) {
        const forward = king || dy === (seat === 0 ? -1 : 1);
        if (!forward && rules.backwardCapture !== true) continue;
        let x = (from % SIZE) + dx;
        let y = Math.floor(from / SIZE) + dy;
        const inside = () => x >= 0 && x < SIZE && y >= 0 && y < SIZE;
        const advance = () => {
            x += dx;
            y += dy;
        };
        while (inside() && cells[y * SIZE + x] === EMPTY) {
            if (forward) steps.push(from * 64 + y * SIZE + x);
            if (!flies) break;
            advance();
        }
        if (!inside() || cells[y * SIZE + x] === EMPTY) continue;
        if (ownerOf(cells[y * SIZE + x]!) === seat) continue;
        advance();
        while (inside() && cells[y * SIZE + x] === EMPTY) {
            jumps.push(from * 64 + y * SIZE + x);
            if (!flies) break;
            advance();
        }
    }
    return { steps, jumps };
}

function movesFor(
    cells: readonly number[],
    seat: base.Seat,
    chain: number | null,
    rules: HouseRules
): number[] {
    if (chain !== null) return reach(cells, chain, rules).jumps;
    const steps: number[] = [];
    const jumps: number[] = [];
    for (const [cell, piece] of cells.entries()) {
        if (ownerOf(piece) !== seat) continue;
        const found = reach(cells, cell, rules);
        steps.push(...found.steps);
        jumps.push(...found.jumps);
    }
    if (rules.forcedCapture === false) return [...jumps, ...steps];
    return jumps.length ? jumps : steps;
}

export const checkers: base.BoardRules = {
    depth: 6,
    start(first, rules = {}) {
        const cells = Array.from({ length: SIZE * SIZE }, (_, cell) => {
            const row = Math.floor(cell / SIZE);
            if ((row + (cell % SIZE)) % 2 === 0) return EMPTY;
            return row < 3 ? 1 : row > 4 ? 0 : EMPTY;
        });
        return base.freshPosition(cells, first, [], rules);
    },
    moves: (position) =>
        position.winner === null
            ? movesFor(position.cells, position.turn, position.chain, position.rules)
            : [],
    apply(position, move): base.Position {
        const seat = position.turn;
        const from = moveFrom(move);
        const to = moveTo(move);
        const cells = [...position.cells];
        const piece = cells[from]!;
        const jumped = takenBy(cells, move);
        cells[from] = EMPTY;
        if (jumped !== null) cells[jumped] = EMPTY;
        const crowned = !isKing(piece) && Math.floor(to / SIZE) === (seat === 0 ? 0 : SIZE - 1);
        cells[to] = crowned ? piece + 2 : piece;
        const again = jumped !== null && !crowned && reach(cells, to, position.rules).jumps.length > 0;
        const quiet = jumped === null && isKing(piece) ? position.quiet + 1 : 0;
        const turn = again ? seat : otherSeat(seat);
        const stuck = !again && movesFor(cells, turn, null, position.rules).length === 0;
        // Where giving every piece away wins, whoever cannot move has won
        const victor = position.rules.giveaway === true ? turn : seat;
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
            winner: stuck ? victor : quiet >= QUIET_LIMIT ? "draw" : null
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
        return position.rules.giveaway === true ? -total : total;
    }
};
