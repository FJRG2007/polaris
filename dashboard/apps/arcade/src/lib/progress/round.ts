/**
 * One round of a server-held match, from its first turn to its result: its id,
 * what it emitted, and the result of each seat an account holds.
 */

import type { Level } from "../party/ai";
import { randomUUID } from "node:crypto";
import type { Match } from "../party/engine";
import type { Mode, Outcome } from "./levels";
import { levelRules, levelStars } from "../party/memory/levels";
import { dailyMatchId } from "../party/word/rules";
import { endEvents, scoreOf, stepEvents, winnerOf, type Emit } from "./events";

export interface Round {
    readonly id: string;
    readonly startedAt: number;
    readonly tally: Map<string, Record<string, number>>;
    /** Who walked out of a round that went on without them (a quiz). */
    readonly left: Set<string>;
}

export interface MatchResult {
    readonly matchId: string;
    readonly userId: string;
    readonly game: Match["kind"];
    readonly mode: Mode;
    readonly opponent: "person" | "guest" | "bot" | "none";
    readonly outcome: Outcome;
    readonly score: number | null;
    readonly durationMs: number;
    readonly events: Record<string, number>;
    /** Ended by somebody walking out, so it sets no time record. */
    readonly forfeit?: boolean;
    /** A level of the Twin cards path cleared, and the stars it was worth. */
    readonly level?: { readonly number: number; readonly stars: number };
}

export interface Seats {
    /** The account behind each player that has one, by player id. */
    readonly accounts: ReadonlyMap<string, string>;
    readonly computers: ReadonlyMap<string, Level>;
}

const running = (match: Match) => match.phase !== "lobby" && match.phase !== "over";

/** Whether anybody has played yet: leaving before that costs nothing. */
export function hasStarted(match: Match): boolean {
    if (match.quiz)
        return (
            match.index > 0 ||
            match.phase === "reveal" ||
            match.players.some((player) => player.choice !== null)
        );
    const puzzled = match.memory?.boards.some((board) => board.moves || board.open.length);
    return Boolean(
        match.last !== null ||
        match.strike ||
        match.race?.ply ||
        match.chess?.san.length ||
        match.shed?.ply ||
        match.brisca?.ply ||
        match.chinchon?.ply ||
        puzzled ||
        match.mines?.mine ||
        match.word?.boards.some((board) => board.length) ||
        match.reaction?.results[0]!.some((each) => each !== null) ||
        match.draw?.ops.length ||
        (match.draw?.turn ?? 0) > 1 ||
        match.bingo?.count ||
        match.dominoes?.ply ||
        match.pool?.shots
    );
}

/** Moves the round on with the match; answers the results once it has ended. */
export function follow(
    round: Round | null,
    before: Match,
    after: Match,
    seats: Seats,
    now: number
): { round: Round | null; results: MatchResult[] } {
    // Back to waiting for a player: that round has no result
    if (after.phase === "lobby") return { round: null, results: [] };
    if (!running(before) && running(after))
        return {
            round: { id: randomUUID(), startedAt: now, tally: new Map(), left: new Set() },
            results: []
        };
    if (!round || before === after) return { round, results: [] };
    const emit: Emit = (playerId, name) => {
        const own = round.tally.get(playerId) ?? {};
        own[name] = (own[name] ?? 0) + 1;
        round.tally.set(playerId, own);
    };
    stepEvents(before, after, emit);
    if (after.phase !== "over" || before.phase === "over") return { round, results: [] };
    endEvents(after, round.tally, emit);
    return { round: null, results: resultsOf(round, after, seats, now) };
}

/** What walking out of a running round settles: a loss for each of `leavers`,
 *  and a win for `winner` where one side is left to take it. */
export function forfeit(
    round: Round,
    match: Match,
    seats: Seats,
    leavers: readonly string[],
    winner: string | null,
    now: number
): MatchResult[] {
    const outcomes = new Map<string, Outcome>(leavers.map((id) => [id, "loss"]));
    if (winner) outcomes.set(winner, "win");
    return match.players.flatMap((player, seat) => {
        const outcome = outcomes.get(player.id);
        const result = outcome && resultOf(round, match, seats, seat, outcome, now);
        // Neither what the match had emitted nor its points are anybody's yet
        return result ? [{ ...result, score: null, events: {}, forfeit: true }] : [];
    });
}

function resultOf(
    round: Round,
    match: Match,
    seats: Seats,
    seat: number,
    outcome: Outcome,
    now: number
): MatchResult | null {
    const users = match.players.map((player) => seats.accounts.get(player.id));
    const userId = users[seat];
    // Somebody playing both sides of a match earns nothing from it
    if (!userId || users.filter((each) => each === userId).length > 1) return null;
    const bot = seats.computers.size > 0;
    const person = users.some((each, other) => other !== seat && each);
    return {
        // A daily word counts once however often it is opened
        matchId: match.word?.day ? dailyMatchId(match.word.lang, match.word.day) : round.id,
        userId,
        game: match.kind,
        mode: bot ? "bot" : "online",
        opponent: bot ? "bot" : outcome === "solo" ? "none" : person ? "person" : "guest",
        outcome,
        score: scoreOf(match, seat),
        durationMs: Math.max(0, now - round.startedAt),
        events: { ...round.tally.get(match.players[seat]!.id) }
    };
}

function resultsOf(round: Round, match: Match, seats: Seats, now: number): MatchResult[] {
    const winner = winnerOf(match);
    // The wheel ranks its sides, by slices first where those are played for
    const tokens = match.rules?.goal === "tokens";
    const ranked = (side: { score: number; tokens?: readonly unknown[] }) =>
        (tokens ? (side.tokens?.length ?? 0) * 1e9 : 0) + side.score;
    const sides = match.trivia?.sides;
    const standings = (sides ?? match.players).map(ranked);
    const top = Math.max(...standings);
    const tied = standings.filter((each) => each === top).length > 1;
    // A puzzle may be won by several at once, or by nobody
    const winners =
        match.race?.winners ??
        match.brisca?.winners ??
        match.memory?.winners ??
        match.mines?.winners ??
        match.word?.winners ??
        match.reaction?.winners ??
        match.bingo?.winners ??
        match.dominoes?.winners ??
        match.pool?.winners;
    const drawn = match.draw?.winners;
    // Pool's computer takes its skill from the match's rules
    const hard =
        match.kind === "pool"
            ? seats.computers.size > 0 && match.rules.skill === "hard"
            : [...seats.computers.values()].includes("hard");
    const table = match.memory;
    const path = table?.level ? levelRules(table.level) : null;
    return match.players.flatMap((player, seat) => {
        // Settled when they gave up or walked out
        if (round.left.has(player.id)) return [];
        let outcome: Outcome;
        // Outlasting somebody who walked out is not playing alone
        // A word is found or it is not, alone too: that is what its streak counts
        if (match.players.length === 1 && !round.left.size && !match.word) outcome = "solo";
        else if (match.quiz) {
            const own = sides?.find((side) => side.id === player.side) ?? player;
            outcome = ranked(own) < top ? "loss" : tied ? "draw" : "win";
        } else if (drawn)
            outcome = !drawn.includes(seat) ? "loss" : drawn.length > 1 ? "draw" : "win";
        else if (winners) outcome = winners.includes(seat) ? "win" : "loss";
        else outcome = winner === "draw" ? "draw" : winner === seat ? "win" : "loss";
        let result = resultOf(round, match, seats, seat, outcome, now);
        if (!result) return [];
        if (table && path) {
            const durationMs = (table.endedAt ?? now) - (table.startedAt ?? now);
            const moves = table.boards[0]!.moves;
            const stars = table.winners?.length ? levelStars(path, moves, durationMs) : 0;
            // A level not cleared leaves nothing behind
            if (!stars) return [];
            result = { ...result, durationMs, level: { number: path.level, stars } };
        }
        if (outcome === "win" && hard) result.events["beat-hard"] = 1;
        return [result];
    });
}
