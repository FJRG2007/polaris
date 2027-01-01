/** Who is most likely: a question, everybody votes for one of the table, and the
 *  most voted take a point. */

import { QUESTION_COUNT } from "./questions";
import { best, shuffled, type Actor, type Context, type ExtraBase } from "../extra";

export interface LikelyState extends ExtraBase {
    readonly kind: "likely";
    readonly stage: "vote" | "reveal" | "over";
    readonly round: number;
    readonly rounds: number;
    readonly questions: readonly number[];
    /** Who each voter chose this round, shown only once it closes. */
    readonly votes: Readonly<Record<string, string>>;
}

const until = (context: Context) =>
    context.timed ? context.now + Number(context.rules.voteSeconds) * 1000 : null;

export function startLikely(context: Context): LikelyState {
    const rounds = Math.min(Number(context.rules.rounds), QUESTION_COUNT);
    return {
        kind: "likely",
        stage: "vote",
        round: 0,
        rounds,
        questions: shuffled(QUESTION_COUNT, context.random).slice(0, rounds),
        votes: {},
        deadline: until(context),
        over: false,
        ply: 0,
        scores: {},
        winnerIds: null
    };
}

export function tally(votes: Readonly<Record<string, string>>): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const target of Object.values(votes)) counts[target] = (counts[target] ?? 0) + 1;
    return counts;
}

/** Closes the round: everyone tied at the top takes a point. */
function reveal(state: LikelyState): LikelyState {
    const counts = tally(state.votes);
    const top = Math.max(0, ...Object.values(counts));
    const scores = { ...state.scores };
    for (const [id, count] of Object.entries(counts))
        if (count === top) scores[id] = (scores[id] ?? 0) + 1;
    return { ...state, stage: "reveal", scores, deadline: null };
}

const everyone = (state: LikelyState, context: Context) =>
    context.players.every((player) => player.id in state.votes);

export type LikelyAction = { type: "vote"; player: string } | { type: "advance"; at: number };

export function actLikely(
    state: LikelyState,
    actor: Actor,
    action: LikelyAction,
    context: Context
): LikelyState | null {
    const id = actor.playerId;
    const seated = (player: string) => context.players.some((each) => each.id === player);
    if (action.type === "vote") {
        if (state.stage !== "vote" || id === null || !seated(id) || id in state.votes) return null;
        if (!seated(action.player)) return null;
        if (action.player === id && context.rules.selfVote === false) return null;
        const votes = { ...state.votes, [id]: action.player };
        const next = { ...state, votes, ply: state.ply + 1 };
        return everyone(next, context) ? reveal(next) : next;
    }
    if (!actor.host || action.at !== state.round) return null;
    if (state.stage === "vote") return reveal(state);
    if (state.stage !== "reveal") return null;
    if (state.round + 1 < state.rounds)
        return {
            ...state,
            stage: "vote",
            round: state.round + 1,
            votes: {},
            deadline: until(context)
        };
    const ids = context.players.map((player) => player.id);
    return { ...state, stage: "over", over: true, winnerIds: best(ids, state.scores) };
}

export function tickLikely(state: LikelyState): LikelyState | null {
    return state.stage === "vote" ? reveal(state) : null;
}

export function leaveLikely(state: LikelyState, id: string, context: Context): LikelyState {
    const votes = Object.fromEntries(
        Object.entries(state.votes).filter(([voter, target]) => voter !== id && target !== id)
    );
    const next = { ...state, votes };
    return state.stage === "vote" && everyone(next, context) ? reveal(next) : next;
}

export interface LikelyView {
    readonly kind: "likely";
    readonly stage: LikelyState["stage"];
    readonly round: number;
    readonly rounds: number;
    /** Its place in the question lists. */
    readonly question: number;
    readonly seconds: number;
    readonly remainingMs: number | null;
    readonly voted: readonly string[];
    readonly yours: string | null;
    readonly selfVote: boolean;
    /** Votes each player got, once the round closes. */
    readonly counts: Readonly<Record<string, number>> | null;
    readonly winnerIds: readonly string[] | null;
}

export function viewLikely(state: LikelyState, actor: Actor, context: Context): LikelyView {
    return {
        kind: "likely",
        stage: state.stage,
        round: state.round,
        rounds: state.rounds,
        question: state.questions[state.round]!,
        seconds: Number(context.rules.voteSeconds),
        remainingMs: state.deadline === null ? null : Math.max(0, state.deadline - context.now),
        voted: Object.keys(state.votes),
        yours: actor.playerId === null ? null : (state.votes[actor.playerId] ?? null),
        selfVote: context.rules.selfVote !== false,
        counts: state.stage === "vote" ? null : tally(state.votes),
        winnerIds: state.winnerIds
    };
}
