/**
 * Chess inside a party match: its round, its moves, the offers between the two
 * sides and the clock's increment. The engine lends its own clock and ending,
 * and hands in a copy of the match that is changed here.
 */

import * as game from "./game";
import * as board from "./board";
import { evaluate } from "./bot";
import { clockOf } from "./options";
import type { Match } from "../engine";
import type { Action } from "../schema";

export interface Turns {
    readonly stop: (match: Match, now: number) => void;
    readonly start: (match: Match, now: number) => void;
    readonly finish: (match: Match, winner: game.ChessSeat | "draw", line: number[]) => void;
}

/** Sets the board and clock of a new round; the starter plays white. */
export function beginChess(match: Match, random: () => number = Math.random): void {
    const chess960 = match.rules.variant === "chess960";
    const start = chess960 ? Math.floor(random() * 960) : board.STANDARD_START;
    match.chess = game.newChess(start, chess960, match.starter);
    match.clockMs = clockOf(match.rules.clock).time;
}

export function chessMove(
    match: Match,
    seat: game.ChessSeat,
    action: Extract<Action, { type: "move" }>,
    now: number,
    turns: Turns
): boolean {
    if (!match.chess || match.phase !== "playing" || match.turn !== seat) return false;
    const played = game.playChess(match.chess, action.move, action.promotion);
    if (!played) return false;
    const timed = match.deadline !== null;
    turns.stop(match, now);
    if (timed) match.banks[seat] += clockOf(match.rules.clock).increment;
    match.chess = played.state;
    match.last = action.move;
    if (played.winner !== null) turns.finish(match, played.winner, []);
    else {
        match.turn = played.turn;
        turns.start(match, now);
    }
    return true;
}

function end(match: Match, winner: game.ChessSeat | "draw", reason: game.ChessReason) {
    match.chess = { ...match.chess!, reason, offer: null };
    match.winner = winner;
}

/** Running out of time loses, unless the other side could never give mate. */
export function chessTimeout(match: Match, turns: Turns): void {
    const state = match.chess!;
    const other: game.ChessSeat = match.turn === 0 ? 1 : 0;
    const position = game.boardAt(state);
    const color: board.Color = other === state.white ? 1 : -1;
    const drawn = board.bareKing(position, color) || board.insufficientMaterial(position);
    end(match, drawn ? "draw" : other, drawn ? "timeMaterial" : "time");
    turns.finish(match, drawn ? "draw" : other, []);
}

function takeBack(match: Match, by: game.ChessSeat, now: number, turns: Turns): boolean {
    const plies = game.takebackPlies(match.chess!, by);
    if (!plies) return false;
    turns.stop(match, now);
    match.chess = game.takeBack(match.chess!, plies);
    match.turn = by;
    const before = match.chess.moves[match.chess.moves.length - 1];
    match.last =
        before === undefined ? null : board.fromOf(before) * 64 + board.toOf(before);
    turns.start(match, now);
    return true;
}

/** What one side does besides moving. The computer answers an offer at once. */
export function chessAction(
    match: Match,
    seat: game.ChessSeat,
    what: Extract<Action, { type: "chess" }>["do"],
    now: number,
    turns: Turns
): boolean {
    const state = match.chess;
    if (!state || match.phase !== "playing") return false;
    const other: game.ChessSeat = seat === 0 ? 1 : 0;
    const computer = match.players[other]?.computer === true;
    const theirs = state.offer?.by === other ? state.offer.kind : null;
    switch (what) {
        case "resign":
            end(match, other, "resign");
            turns.finish(match, other, []);
            return true;
        case "offerDraw":
        case "acceptDraw": {
            if (theirs === "draw") {
                end(match, "draw", "agreement");
                turns.finish(match, "draw", []);
                return true;
            }
            if (what === "acceptDraw" || state.offer) return false;
            if (!computer) {
                match.chess = { ...state, offer: { kind: "draw", by: seat } };
                return true;
            }
            // It agrees where it does not think it stands better
            const position = game.boardAt(state);
            const mine = other === state.white ? 1 : -1;
            if (state.moves.length < 20 || evaluate(position) * position.turn * mine > 0)
                return false;
            end(match, "draw", "agreement");
            turns.finish(match, "draw", []);
            return true;
        }
        case "askTakeback":
            if (state.offer || !game.takebackPlies(state, seat)) return false;
            if (computer) return takeBack(match, seat, now, turns);
            match.chess = { ...state, offer: { kind: "takeback", by: seat } };
            return true;
        case "acceptTakeback":
            return theirs === "takeback" && takeBack(match, other, now, turns);
        case "declineDraw":
        case "declineTakeback":
            if (theirs !== (what === "declineDraw" ? "draw" : "takeback")) return false;
            match.chess = { ...state, offer: null };
            return true;
    }
}
