/**
 * The named events a match emits, read off the server's own match as it moves
 * on. Nothing a browser sends names an event: every one is derived here.
 */

import * as sea from "../party/rules/sea";
import type { Match } from "../party/engine";
import { solvedByOwnHand } from "../party/sudoku/rules";

/** Takes one event of one player. */
export type Emit = (playerId: string, name: string) => void;

const FLAWLESS_QUESTIONS = 5;
const CROWD = 10;

/** What one step of a match (a move, a throw, a closed question) set off. */
export function stepEvents(before: Match, after: Match, emit: Emit) {
    if (after.kind === "quiz") {
        if (before.phase === "question" && after.phase === "reveal")
            for (const player of after.players) if (player.gain > 0) emit(player.id, "correct");
        return;
    }
    if (after.race && before.race && after.race.ply !== before.race.ply) {
        const actor = after.players[after.race.actor]?.id;
        if (actor)
            for (const name of after.race.events)
                if (name === "capture" || name === "death" || name === "goose") emit(actor, name);
        after.race.pawns.forEach((own, seat) => {
            const home = own.some((at, pawn) => at < 0 && before.race!.pawns[seat]![pawn]! >= 0);
            const id = after.players[seat]?.id;
            if (home && id) emit(id, "sent-home");
        });
    }
    const table = after.backgammon;
    if (table && before.backgammon && table.ply > before.backgammon.ply && table.last) {
        const id = after.players[table.last.side]?.id;
        // A checker hit leaves the other side one more on its bar
        const rival = table.last.side === 0 ? 1 : 0;
        if (id && table.sides[rival][24]! > before.backgammon.sides[rival][24]!)
            emit(id, "blot-hit");
    }
    // Every game of a match, not only the one that ends it
    const result = table?.result;
    if (result && before.backgammon?.step !== "between") {
        const id = after.players[result.winner]?.id;
        if (id && (result.kind === "gammon" || result.kind === "backgammon")) emit(id, "gammon");
    }
    const mover = before.players[before.turn]?.id;
    const position = after.position;
    if (mover && position && before.position && position.ply !== before.position.ply) {
        if (after.kind === "checkers" && before.position.chain !== null) emit(mover, "jump-on");
        if (after.kind === "dots" && position.streak === 4) emit(mover, "box-chain");
        if (after.kind === "mancala" && position.event === "capture") {
            const taken = position.removed.reduce(
                (sum, hole) => sum + before.position!.cells[hole]!,
                0
            );
            if (taken >= 6) emit(mover, "big-capture");
        }
    }
    const strike = after.strike;
    if (strike && strike.seq !== before.strike?.seq && strike.weapon === "sonar") {
        const id = after.players[strike.by]?.id;
        if (id && after.pings[strike.by].at(-1)?.found) emit(id, "sonar-find");
    }
    if (mover && after.chess && before.chess && after.chess.san.length > before.chess.san.length)
        if (/=[NBR]/.test(after.chess.san.at(-1)!)) emit(mover, "underpromotion");
}

/** The winning seat, "draw", or null where there is no single one: a game of
 *  questions ranks by points, and a puzzle may be shared. */
export function winnerOf(match: Match): number | "draw" | null {
    if (match.quiz) return null;
    if (match.shed) return match.shed.winner;
    if (match.race) return match.race.winner;
    return match.winner;
}

/** Whether a line of cells on a board `width` wide runs across rows and columns. */
const diagonal = (line: readonly number[], width: number) =>
    line.length > 1 &&
    line[0]! % width !== line[1]! % width &&
    Math.floor(line[0]! / width) !== Math.floor(line[1]! / width);

const side = (cells: number) => Math.round(Math.sqrt(cells));

function boardEndEvents(match: Match, seat: number, emit: (name: string) => void) {
    const position = match.position;
    if (!position) return;
    const other = seat === 0 ? 1 : 0;
    const { cells } = position;
    if (match.kind === "gomoku") {
        if (diagonal(position.line, side(cells.length))) emit("diagonal");
        if (cells.filter((cell) => cell === seat).length <= 6) emit("lightning");
    }
    if (match.kind === "reversi") {
        const width = side(cells.length);
        const corners = [0, width - 1, width * (width - 1), width * width - 1];
        if (corners.every((cell) => cells[cell] === seat)) emit("corners");
        if (!cells.includes(other)) emit("wipeout");
    }
    // A king is the man's number plus two
    if (match.kind === "checkers" && cells.filter((piece) => piece === seat + 2).length >= 3)
        emit("kings");
    if (match.kind === "dots" && position.boxes.length && !position.boxes.includes(other))
        emit("shutout");
    if (match.kind === "mancala" && cells[seat ? 13 : 6]! - cells[seat ? 6 : 13]! >= 20)
        emit("landslide");
}

/** What the finished match itself shows. `tally` is what its steps emitted. */
export function endEvents(
    match: Match,
    tally: ReadonlyMap<string, Readonly<Record<string, number>>>,
    emit: Emit
) {
    if (match.kind === "quiz") {
        const questions = match.quiz?.questions.length ?? 0;
        for (const player of match.players) {
            if (questions >= FLAWLESS_QUESTIONS && tally.get(player.id)?.correct === questions)
                emit(player.id, "perfect");
            if (match.players.length >= CROWD) emit(player.id, "crowd");
        }
        return;
    }
    const grid = match.sudoku;
    for (const winner of grid?.winners ?? []) {
        const player = match.players[winner];
        if (!player || !solvedByOwnHand(grid!, winner)) continue;
        if (grid!.check && !grid!.mistakes[winner] && !grid!.hints[winner])
            emit(player.id, "clean-grid");
        if (grid!.difficulty === "expert") emit(player.id, "expert-grid");
    }
    const seat = winnerOf(match);
    if (typeof seat !== "number") return;
    const id = match.players[seat]?.id;
    if (!id) return;
    const won = (name: string) => emit(id, name);
    if (match.kind === "three" || match.kind === "four") {
        const width =
            match.kind === "three" ? side(match.board.length) : (match.rules.columns ?? 7);
        if (diagonal(match.line, Number(width))) won("diagonal");
        // No disc of the winner's outside the line
        if (match.board.filter((cell) => cell === seat).length === match.line.length)
            won("lightning");
    }
    boardEndEvents(match, seat, won);
    if (match.kind === "sea") {
        const fleet = match.fleets[seat as 0 | 1];
        const shots = match.shots[seat === 0 ? 1 : 0];
        if (fleet && !sea.seaReport(fleet, shots).shots.some((shot) => shot.hit)) won("untouched");
        if (match.strike?.weapon === "bomb") won("bomb-finish");
    }
    const san = match.chess?.san.at(-1);
    if (san?.endsWith("#")) {
        if (match.chess!.san.length <= 8) won("quick-mate");
        if (san.startsWith("O-O")) won("castle-mate");
    }
    if (match.kind === "parchis" && !tally.get(id)?.["sent-home"]) won("unscathed");
}

/** A player's score where the game has one, for personal bests. */
export function scoreOf(match: Match, seat: number): number | null {
    if (match.quiz) return match.players[seat]!.score;
    const position = match.position;
    if (!position) return null;
    if (match.kind === "reversi") return position.cells.filter((cell) => cell === seat).length;
    if (match.kind === "dots") return position.boxes.filter((owner) => owner === seat).length;
    if (match.kind === "mancala") return position.cells[seat ? 13 : 6]!;
    return null;
}
