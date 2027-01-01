/**
 * The named events a match emits, read off the server's own match as it moves
 * on. Nothing a browser sends names an event: every one is derived here.
 */

import * as sea from "../party/rules/sea";
import { SHARP_TRIES, TRIES, boardOf } from "../party/word/rules";
import { FLASH_MS, HITS_FOR_AVERAGE, averageOf, hitsOf } from "../party/reaction/rules";
import { pointsOf } from "../party/brisca/game";
import type { Match } from "../party/engine";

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
    drawEvents(before, after, emit);
    const table = after.brisca;
    if (table?.last && table.events.includes("trick")) {
        const worth = table.last.plays.reduce((sum, play) => sum + pointsOf(play.card), 0);
        const id = after.players[table.last.winner]?.id;
        // An ace and a three in one trick, or more
        if (id && worth >= 21) emit(id, "rich-trick");
    }
    const hands = after.chinchon;
    if (hands && hands.closer !== null && hands.events.includes("close")) {
        const id = after.players[hands.closer]?.id;
        if (id && hands.events.includes("clean")) emit(id, "clean-close");
        if (id && hands.events.includes("chinchon")) emit(id, "chinchon");
    }
    const strike = after.strike;
    if (strike && strike.seq !== before.strike?.seq && strike.weapon === "sonar") {
        const id = after.players[strike.by]?.id;
        if (id && after.pings[strike.by].at(-1)?.found) emit(id, "sonar-find");
    }
    if (mover && after.chess && before.chess && after.chess.san.length > before.chess.san.length)
        if (/=[NBR]/.test(after.chess.san.at(-1)!)) emit(mover, "underpromotion");
}

/** A drawing turn: the first to guess, and a drawing everyone got. */
function drawEvents(before: Match, after: Match, emit: Emit) {
    const [was, now] = [before.draw, after.draw];
    if (!was || !now || was.turn !== now.turn) return;
    const [first] = Object.keys(now.guessed);
    if (first && !Object.keys(was.guessed).length) emit(first, "first-guess");
    const others = after.players.filter((each) => each.id !== now.drawer);
    const closed = was.stage === "drawing" && now.stage === "reveal";
    if (closed && others.length > 1 && others.every((each) => each.id in now.guessed))
        emit(now.drawer, "all-guessed");
}

/** The winning seat, "draw", or null where there is no single one: a game of
 *  questions ranks by points, and a puzzle may be shared. */
export function winnerOf(match: Match): number | "draw" | null {
    if (match.quiz) return null;
    if (match.shed) return match.shed.winner;
    if (match.draw?.winners)
        return match.draw.winners.length === 1 ? match.draw.winners[0]! : "draw";
    // A pair wins together: `winners` holds both, this is the first of them
    if (match.brisca?.winners) return match.brisca.winners[0]!;
    if (match.chinchon) return match.chinchon.winner;
    if (match.race) return match.race.winner;
    return match.winner;
}

/** A full house this early is worth remembering. */
const SWIFT_BALLS = 55;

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
    const { word, reaction } = match;
    for (const [at, player] of match.players.entries()) {
        const tries = word?.winners?.includes(at) && word.boards[boardOf(word, at)]!.length;
        if (tries && tries <= SHARP_TRIES) emit(player.id, "sharp");
        if (reaction && hitsOf(reaction.results, at).some((ms) => ms < FLASH_MS))
            emit(player.id, "flash");
    }
    const { bingo, dominoes } = match;
    for (const at of bingo?.winners ?? []) {
        const id = match.players[at]?.id;
        const last = bingo!.prizes.at(-1)!;
        if (!id) continue;
        if (last.prize === "house" && last.at <= SWIFT_BALLS) emit(id, "swift-house");
        if (bingo!.prizes.length > 1 && bingo!.prizes.every((won) => won.seat === at))
            emit(id, "all-prizes");
    }
    if (dominoes?.result?.by === "locked")
        for (const at of dominoes.winners ?? []) {
            const id = match.players[at]?.id;
            if (id) emit(id, "locked-win");
        }
    const seat = winnerOf(match);
    if (typeof seat !== "number") return;
    const id = match.players[seat]?.id;
    if (!id) return;
    const won = (name: string) => emit(id, name);
    if (match.kind === "three" || match.kind === "four") {
        const width = match.kind === "three" ? side(match.board.length) : (match.rules.columns ?? 7);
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
    if (match.pool?.broke === seat) won("break-pot");
    if (match.kind === "parchis" && !tally.get(id)?.["sent-home"]) won("unscathed");
}

/** A player's score where the game has one, for personal bests. */
export function scoreOf(match: Match, seat: number): number | null {
    if (match.quiz) return match.players[seat]!.score;
    // Tries to spare, so fewer is better; nothing for a word not found
    if (match.word)
        return match.word.winners?.includes(seat)
            ? TRIES + 1 - match.word.boards[boardOf(match.word, seat)]!.length
            : null;
    // An average in milliseconds, kept lowest (`record.ts`)
    if (match.reaction) {
        const { results } = match.reaction;
        return hitsOf(results, seat).length >= HITS_FOR_AVERAGE ? averageOf(results, seat) : null;
    }
    if (match.quiz || match.draw) return match.players[seat]!.score;
    const position = match.position;
    if (!position) return null;
    if (match.kind === "reversi") return position.cells.filter((cell) => cell === seat).length;
    if (match.kind === "dots") return position.boxes.filter((owner) => owner === seat).length;
    if (match.kind === "mancala") return position.cells[seat ? 13 : 6]!;
    return null;
}
