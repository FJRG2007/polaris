/** Every board classic's rules, by kind. */

import { dots } from "./dots";
import { gomoku } from "./gomoku";
import { mancala } from "./mancala";
import { reversi } from "./reversi";
import { checkers } from "./checkers";
import { BOARD_KINDS, type BoardKind, type BoardRules, type Position } from "./types";

export const RULES: Readonly<Record<BoardKind, BoardRules>> = {
    gomoku,
    reversi,
    checkers,
    dots,
    mancala
};

export function isBoardKind(kind: string): kind is BoardKind {
    return (BOARD_KINDS as readonly string[]).includes(kind);
}

/** The position after `move`, or null where it is not allowed. */
export function playMove(kind: BoardKind, position: Position, move: number): Position | null {
    const rules = RULES[kind];
    return rules.moves(position).includes(move) ? rules.apply(position, move) : null;
}
