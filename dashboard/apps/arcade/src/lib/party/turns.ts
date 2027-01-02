/**
 * Whose turn it is in any game played turn by turn, and the turn timer a house
 * rule puts on it. Pure: what happens when the time runs out is `turn-timeout`.
 */

import type { Match } from "./engine";
import { isBoardKind } from "./boards/rules";

/** How many turns in a row may run out before a computer takes the seat. */
export const TIMEOUTS_TO_TAKE_OVER = 3;

export interface Turn {
    readonly seat: number;
    /** Changes with every decision asked of the seat, so its time starts over. */
    readonly key: string;
    /** Time already owed to the screen before the count may start. */
    readonly graceMs: number;
}

/** The turn now waiting on somebody, or null where nothing runs by turns. */
export function turnOf(match: Match): Turn | null {
    if (match.phase !== "playing") return null;
    const at = (seat: number, step: number | string, graceMs = 0): Turn => ({
        seat,
        key: `${seat}:${step}`,
        graceMs
    });
    if (match.race) return at(match.race.turn, match.race.ply);
    // These go by turns in one mode, and only with somebody to hand over to
    const { memory, mines, word, reaction } = match;
    if (memory)
        return memory.mode === "turns" && memory.players > 1
            ? at(memory.turn, memory.boards[0]!.moves)
            : null;
    if (mines) {
        if (mines.mode !== "battle" || mines.players < 2) return null;
        // Digs alone start the time over: a flag must not
        const { open, hit } = mines.boards[0]!;
        return at(mines.turn, open.filter(Boolean).length + hit.length);
    }
    if (word)
        return word.mode === "coop" && word.players > 1
            ? at(word.turn, word.boards[0]!.length)
            : null;
    // The wait to arm is the turn; an armed signal has its own window
    if (reaction)
        return reaction.mode === "turns" && reaction.players > 1 && reaction.goAt === null
            ? at(reaction.turn, reaction.round)
            : null;
    if (match.shed) return match.shed.step === "scored" ? null : at(match.shed.turn, match.shed.ply);
    if (match.brisca)
        return match.brisca.step === "scored" ? null : at(match.brisca.turn, match.brisca.ply);
    if (match.chinchon)
        return match.chinchon.step === "scored"
            ? null
            : at(match.chinchon.turn, match.chinchon.ply);
    if (match.dominoes)
        return match.dominoes.step === "scored"
            ? null
            : at(match.dominoes.turn, match.dominoes.ply);
    if (match.pool) return at(match.turn, match.pool.shots, match.pool.last?.ms ?? 0);
    if (isBoardKind(match.kind))
        return match.position ? at(match.turn, match.position.ply) : null;
    if (match.kind === "three" || match.kind === "four")
        return at(match.turn, match.board.filter((cell) => cell !== null).length);
    if (match.kind === "sea") return at(match.turn, match.strike?.seq ?? 0);
    return null;
}

/** The seconds a turn may take, or 0 where no timer is on. */
export const turnSeconds = (match: Pick<Match, "rules">): number =>
    Number(match.rules.turnTimer) || 0;

/** Starts the timer where a new turn is waiting on a person, and stops it where
 *  none is. Changes `match`, which has to be a fresh copy. */
export function stampTurn(match: Match, now: number): void {
    const turn = turnSeconds(match) ? turnOf(match) : null;
    if (!turn || match.players[turn.seat]?.computer) {
        match.turnKey = null;
        match.turnDue = null;
        return;
    }
    if (turn.key === match.turnKey) return;
    match.turnKey = turn.key;
    match.turnDue = now + turn.graceMs + turnSeconds(match) * 1000;
}
