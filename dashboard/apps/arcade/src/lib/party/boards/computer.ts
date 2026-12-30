/**
 * The computer in the board classics. Easy takes a win, and in gomoku stops
 * one, and otherwise plays loosely; hard looks ahead. The search is bounded by
 * positions, not time, so it never holds the server for long.
 */

import { RULES } from "./rules";
import * as base from "./types";
import { nearCells } from "./gomoku";
import { boxLines, dotsSide, drawnSides, givesAway } from "./dots";

const WIN = 10_000_000;
/** Positions looked at under one move of the computer's own. */
const NODE_BUDGET = 4_000;

function pick<T>(items: readonly T[], random: () => number): T {
    return items[Math.floor(random() * items.length)]!;
}

interface Search {
    readonly rules: base.BoardRules;
    readonly seat: base.Seat;
    nodes: number;
}

function value(
    search: Search,
    position: base.Position,
    depth: number,
    alpha: number,
    beta: number
): number {
    const { rules, seat } = search;
    const { winner } = position;
    // A sooner win and a later loss count for more
    if (winner !== null) return winner === "draw" ? 0 : winner === seat ? WIN + depth : -WIN - depth;
    if (depth <= 0 || search.nodes >= NODE_BUDGET) return rules.evaluate(position, seat);
    search.nodes++;
    const all = rules.moves(position);
    const moves = rules.candidates?.(position, all) ?? all;
    const mine = position.turn === seat;
    let best = mine ? -Infinity : Infinity;
    for (const move of moves) {
        const found = value(search, rules.apply(position, move), depth - 1, alpha, beta);
        best = mine ? Math.max(best, found) : Math.min(best, found);
        if (mine) alpha = Math.max(alpha, best);
        else beta = Math.min(beta, best);
        if (alpha >= beta) break;
    }
    return best;
}

/** Dots and boxes is played by its structure: take boxes, never hand one over
 *  while a safe line is left, and then give away as few as possible. */
function dotsMove(
    position: base.Position,
    moves: number[],
    hard: boolean,
    random: () => number
): number {
    const boxes = boxLines(dotsSide(position.cells));
    const closing = moves.filter((line) =>
        boxes.some((lines, box) => lines.includes(line) && drawnSides(position.cells, box) === 3)
    );
    if (closing.length) return pick(closing, random);
    if (!hard) return pick(moves, random);
    const safe = moves.filter((line) =>
        boxes.every((lines, box) => !lines.includes(line) || drawnSides(position.cells, box) < 2)
    );
    if (safe.length) return pick(safe, random);
    const costs = moves.map((line) => givesAway(position.cells, line));
    const least = Math.min(...costs);
    return pick(
        moves.filter((_, index) => costs[index] === least),
        random
    );
}

/** The computer's move from a position still being played. */
export function boardMove(
    kind: base.BoardKind,
    position: base.Position,
    level: "easy" | "hard",
    random: () => number = Math.random
): number {
    const rules = RULES[kind];
    const moves = rules.moves(position);
    const seat = position.turn;
    if (moves.length <= 1) return moves[0]!;
    if (kind === "dots") return dotsMove(position, moves, level === "hard", random);
    const winning = moves.find((move) => rules.apply(position, move).winner === seat);
    if (winning !== undefined) return winning;
    if (kind === "gomoku") {
        const rival = { ...position, turn: base.otherSeat(seat) };
        const block = moves.find((move) => rules.apply(rival, move).winner === rival.turn);
        if (block !== undefined) return block;
    }
    if (level === "easy")
        return pick(kind === "gomoku" ? nearCells(position.cells) : moves, random);
    const search: Search = { rules, seat, nodes: 0 };
    let best = -Infinity;
    let choices: number[] = [];
    for (const move of rules.candidates?.(position, moves) ?? moves) {
        // Each move gets its own share, so a late one is not judged blind
        search.nodes = 0;
        const next = rules.apply(position, move);
        const found = value(search, next, rules.depth - 1, best - 1, Infinity);
        if (found > best) {
            best = found;
            choices = [move];
        } else if (found === best) choices.push(move);
    }
    return pick(choices, random);
}
