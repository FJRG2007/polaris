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
}

export interface Seats {
    /** The account behind each player that has one, by player id. */
    readonly accounts: ReadonlyMap<string, string>;
    readonly computers: ReadonlyMap<string, Level>;
}

const running = (match: Match) => match.phase !== "lobby" && match.phase !== "over";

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
        return { round: { id: randomUUID(), startedAt: now, tally: new Map() }, results: [] };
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

function resultsOf(round: Round, match: Match, seats: Seats, now: number): MatchResult[] {
    const users = match.players.map((player) => seats.accounts.get(player.id));
    const winner = winnerOf(match);
    const top = Math.max(...match.players.map((player) => player.score));
    const tied = match.players.filter((player) => player.score === top).length > 1;
    const levels = [...seats.computers.values()];
    const bot = levels.length > 0;
    return match.players.flatMap((player, seat) => {
        const userId = users[seat];
        // Somebody playing both sides of a match earns nothing from it
        if (!userId || users.filter((each) => each === userId).length > 1) return [];
        const alone = match.players.length === 1;
        let outcome: Outcome;
        if (alone) outcome = "solo";
        else if (match.kind === "quiz")
            outcome = player.score < top ? "loss" : tied ? "draw" : "win";
        else outcome = winner === "draw" ? "draw" : winner === seat ? "win" : "loss";
        const person = users.some((each, other) => other !== seat && each);
        const events = { ...round.tally.get(player.id) };
        if (outcome === "win" && levels.includes("hard")) events["beat-hard"] = 1;
        return [
            {
                matchId: round.id,
                userId,
                game: match.kind,
                mode: bot ? ("bot" as const) : ("online" as const),
                opponent: bot
                    ? ("bot" as const)
                    : alone
                      ? ("none" as const)
                      : person
                        ? ("person" as const)
                        : ("guest" as const),
                outcome,
                score: scoreOf(match, seat),
                durationMs: Math.max(0, now - round.startedAt),
                events
            }
        ];
    });
}
