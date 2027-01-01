/**
 * Giving a game up. Between two the other seat wins at once; with more at the
 * table a computer plays the seat out, so the round goes on for the rest.
 */

import type { Match } from "./engine";

/** Whether `match` takes a resignation: chess has its own, and a quiz or a
 *  drawing game is simply left. */
export const canResign = (match: Pick<Match, "kind" | "phase">): boolean =>
    (match.phase === "playing" || match.phase === "placing") &&
    match.kind !== "chess" &&
    match.kind !== "quiz" &&
    match.kind !== "trivia" &&
    match.kind !== "draw";

/** Gives `seat` up in `match`, which has to be a fresh copy. */
export function resignSeat(match: Match, seat: number): void {
    if (match.players.length !== 2) {
        match.players = match.players.map((player, at) =>
            at === seat ? { ...player, computer: true } : player
        );
        return;
    }
    const other = seat === 0 ? 1 : 0;
    const winners = [other];
    match.phase = "over";
    match.deadline = null;
    match.winner = other;
    match.line = [];
    match.players[other]!.score += 1;
    if (match.race) match.race = { ...match.race, winner: other, winners };
    if (match.shed) match.shed = { ...match.shed, winner: other, step: "scored" };
    if (match.brisca) match.brisca = { ...match.brisca, winner: other, winners, step: "scored" };
    if (match.chinchon) match.chinchon = { ...match.chinchon, winner: other, step: "scored" };
    if (match.memory) match.memory = { ...match.memory, winners };
    if (match.mines) match.mines = { ...match.mines, winners };
    if (match.word) match.word = { ...match.word, winners };
    if (match.reaction) match.reaction = { ...match.reaction, winners };
    if (match.bingo) match.bingo = { ...match.bingo, winners };
    if (match.dominoes) match.dominoes = { ...match.dominoes, winners, step: "scored" };
}
