/** The computer's moves. Easy takes a win or blocks one and otherwise plays at
 *  random; hard looks ahead. */

import * as grid from "./rules/grid";
import { SEA_SIZE, type Shot } from "./rules/sea";

export type Level = "easy" | "hard";

const WIN = 1_000_000;
const DIRECTIONS = [
    [1, 0],
    [0, 1],
    [1, 1],
    [1, -1]
] as const;
const SIDES = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1]
] as const;

function pick<T>(items: readonly T[], random: () => number): T {
    return items[Math.floor(random() * items.length)]!;
}

/** Every run of `need` cells, counted by who could still complete it. */
function judge(board: readonly grid.Cell[], shape: grid.GridShape, seat: grid.Seat): number {
    const { width, height, need } = shape;
    let total = 0;
    for (let row = 0; row < height; row++) {
        for (let column = 0; column < width; column++) {
            for (const [dx, dy] of DIRECTIONS) {
                const endColumn = column + dx * (need - 1);
                const endRow = row + dy * (need - 1);
                if (endColumn >= width || endRow < 0 || endRow >= height) continue;
                let mine = 0;
                let theirs = 0;
                for (let step = 0; step < need; step++) {
                    const owner = board[(row + dy * step) * width + column + dx * step];
                    if (owner === seat) mine++;
                    else if (owner !== null) theirs++;
                }
                if (!theirs) total += mine * mine;
                if (!mine) total -= theirs * theirs;
            }
        }
    }
    return total;
}

function search(
    board: grid.Cell[],
    shape: grid.GridShape,
    seat: grid.Seat,
    depth: number,
    alpha: number,
    beta: number
): number {
    const moves = grid.legalMoves(board, shape);
    if (moves.length === 0) return 0;
    if (depth === 0) return judge(board, shape, seat);
    for (const move of moves) {
        const cell = grid.landing(board, shape, move)!;
        board[cell] = seat;
        const value = grid.winningLine(board, shape)
            ? WIN + depth
            : -search(board, shape, seat === 0 ? 1 : 0, depth - 1, -beta, -alpha);
        board[cell] = null;
        if (value > alpha) alpha = value;
        if (alpha >= beta) break;
    }
    return alpha;
}

export function gridMove(
    board: readonly grid.Cell[],
    shape: grid.GridShape,
    seat: grid.Seat,
    level: Level,
    random: () => number = Math.random
): number {
    const moves = grid.legalMoves(board, shape);
    const other: grid.Seat = seat === 0 ? 1 : 0;
    const wins = (who: grid.Seat) =>
        moves.find((move) => {
            const tried = [...board];
            tried[grid.landing(board, shape, move)!] = who;
            return grid.winningLine(tried, shape) !== null;
        });
    const urgent = wins(seat) ?? wins(other);
    if (urgent !== undefined) return urgent;
    if (level === "easy") return pick(moves, random);
    // Three in a row is searched to the end; four to a depth that stays instant
    const depth = shape.gravity ? 5 : shape.width * shape.height;
    const scored = moves.map((move) => {
        const tried = [...board];
        tried[grid.landing(tried, shape, move)!] = seat;
        const value = -search(tried, shape, other, depth - 1, -WIN * 2, WIN * 2);
        return { move, value };
    });
    const best = Math.max(...scored.map((each) => each.value));
    return pick(
        scored.filter((each) => each.value === best),
        random
    ).move;
}

/** Where to fire next, from what its own shots have shown. */
export function seaShot(
    shots: readonly Shot[],
    sunk: readonly (readonly number[])[],
    level: Level,
    random: () => number = Math.random
): number {
    const fired = new Set(shots.map((shot) => shot.cell));
    const open = Array.from({ length: SEA_SIZE * SEA_SIZE }, (_, cell) => cell).filter(
        (cell) => !fired.has(cell)
    );
    const gone = new Set(sunk.flat());
    const wounded = shots.filter((shot) => shot.hit && !gone.has(shot.cell)).map((s) => s.cell);
    const step = (cell: number, dx: number, dy: number) => {
        const column = (cell % SEA_SIZE) + dx;
        const row = Math.floor(cell / SEA_SIZE) + dy;
        if (column < 0 || column >= SEA_SIZE || row < 0 || row >= SEA_SIZE) return null;
        return row * SEA_SIZE + column;
    };
    const near: number[] = [];
    const inLine: number[] = [];
    for (const cell of wounded) {
        for (const [dx, dy] of SIDES) {
            const next = step(cell, dx, dy);
            if (next === null || fired.has(next)) continue;
            near.push(next);
            const behind = step(cell, -dx, -dy);
            if (behind !== null && wounded.includes(behind)) inLine.push(next);
        }
    }
    if (level === "hard" && inLine.length) return pick(inLine, random);
    if (near.length) return pick(near, random);
    // Hunting: the shortest ship covers two cells, so every other square finds them all
    const checker = open.filter((c) => ((c % SEA_SIZE) + Math.floor(c / SEA_SIZE)) % 2 === 0);
    return pick(level === "hard" && checker.length ? checker : open, random);
}
