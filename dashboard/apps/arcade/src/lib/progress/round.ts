/**
 * One round of a server-held match, from its first turn to its result: its id,
 * what it emitted, and the result of each seat an account holds.
 */

import type { Level } from "../party/ai";
import { randomUUID } from "node:crypto";
import type { Match } from "../party/engine";
import type { Mode, Outcome } from "./levels";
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
}

export interface Seats {
    /** The account behind each player that has one, by player id. */
    readonly accounts: ReadonlyMap<string, string>;
    readonly computers: ReadonlyMap<string, Level>;
}

const running = (match: Match) => match.phase !== "lobby" && match.phase !== "over";

/** Whether anybody has played yet: leaving before that costs nothing. */
export function hasStarted(match: Match): boolean {
    if (match.kind === "quiz")
        return (
            match.index > 0 ||
            match.phase === "reveal" ||
            match.players.some((player) => player.choice !== null)
        );
    return Boolean(
        match.last !== null || match.strike || match.race?.ply || match.chess?.san.length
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
        matchId: round.id,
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
    const top = Math.max(...match.players.map((player) => player.score));
    const tied = match.players.filter((player) => player.score === top).length > 1;
    const hard = [...seats.computers.values()].includes("hard");
    return match.players.flatMap((player, seat) => {
        let outcome: Outcome;
        // Outlasting somebody who walked out is not playing alone
        if (match.players.length === 1 && !round.left.size) outcome = "solo";
        else if (match.kind === "quiz")
            outcome = player.score < top ? "loss" : tied ? "draw" : "win";
        else outcome = winner === "draw" ? "draw" : winner === seat ? "win" : "loss";
        const result = resultOf(round, match, seats, seat, outcome, now);
        if (!result) return [];
        if (outcome === "win" && hard) result.events["beat-hard"] = 1;
        return [result];
    });
}
