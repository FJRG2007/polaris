/**
 * Spark: wait for the light, then press as fast as you can; a press before it is
 * a foul. Five rounds. Together everyone waits for the same signal and the
 * fastest takes the round; in turns each player arms their own.
 *
 * Each screen times its own press, so a slow connection costs nobody: the server
 * only refuses a time that could not have happened after its signal.
 */

import { seeded } from "../puzzle/seeded";
import { bounded, choice, type HouseRules, type RuleOptions } from "../rules/options";

export const ROUNDS = 5;
/** Below this a press was a guess, not a reaction. */
export const MIN_MS = 80;
/** A signal unanswered this long is missed. */
export const WINDOW_MS = 3000;
/** How long past the window a slow connection may still report. */
export const GRACE_MS = 1500;
/** Early by the clock of a screen that drew the signal sooner than asked. */
const SLACK_MS = 300;
const WAIT_MS = { least: 1500, spread: 3000 } as const;
/** Between a round of everybody's and the next signal, so results are read. */
const PAUSE_MS = 1500;
/** Valid presses a match needs before its average is a personal best. */
export const HITS_FOR_AVERAGE = 3;
/** A press this fast is worth an achievement. */
export const FLASH_MS = 220;

export const FOUL = -1;
export const MISS = -2;

export const REACTION_OPTIONS: RuleOptions = {
    players: bounded(1, 4, 2),
    mode: choice("together", "turns")
};

export type ReactionEvent = "armed" | "tap" | "foul";

export interface ReactionState {
    readonly mode: "together" | "turns";
    readonly players: number;
    readonly round: number;
    /** In turns mode, whose press is awaited. */
    readonly turn: number;
    /** When the signal shows, or null while it waits to be armed. */
    readonly goAt: number | null;
    /** Counts the signals armed, so a screen starts its timer once for each. */
    readonly armed: number;
    /** By round, then seat: milliseconds, `FOUL`, `MISS`, or null while awaited. */
    readonly results: readonly (readonly (number | null)[])[];
    /** Rounds taken by each seat. */
    readonly points: readonly number[];
    readonly last: { readonly seq: number; readonly event: ReactionEvent; readonly seat: number } | null;
    readonly seed: string;
    readonly winners: readonly number[] | null;
}

const delay = (seed: string, armed: number) =>
    WAIT_MS.least + Math.floor(seeded(`${seed}.${armed}`)() * WAIT_MS.spread);

export function startReaction(
    rules: HouseRules,
    players: number,
    seed: string,
    now: number
): ReactionState {
    const mode = players > 1 && rules.mode !== "turns" ? "together" : "turns";
    const together = mode === "together";
    return {
        mode,
        players,
        round: 0,
        turn: 0,
        // The first signal of a shared round waits for everyone to look
        goAt: together ? now + PAUSE_MS + delay(seed, 1) : null,
        armed: together ? 1 : 0,
        results: Array.from({ length: ROUNDS }, () => Array.from({ length: players }, () => null)),
        points: Array.from({ length: players }, () => 0),
        last: null,
        seed,
        winners: null
    };
}

/** When the signal now armed stops being waited for. */
export const dueAt = (state: ReactionState): number | null =>
    state.winners || state.goAt === null ? null : state.goAt + WINDOW_MS + GRACE_MS;

export const hitsOf = (results: ReactionState["results"], seat: number): number[] =>
    results.flatMap((row) => ((row[seat] ?? -1) > 0 ? [row[seat]!] : []));

export function averageOf(results: ReactionState["results"], seat: number): number | null {
    const hits = hitsOf(results, seat);
    return hits.length ? Math.round(hits.reduce((sum, each) => sum + each, 0) / hits.length) : null;
}

export function bestOf(results: ReactionState["results"], seat: number): number | null {
    const hits = hitsOf(results, seat);
    return hits.length ? Math.min(...hits) : null;
}

/** Most rounds taken, then the lower average; nobody who never hit wins. */
function winnersOf(state: ReactionState): number[] {
    const ranked = Array.from({ length: state.players }, (_, seat) => ({
        seat,
        points: state.points[seat]!,
        average: averageOf(state.results, seat)
    })).filter((each) => each.average !== null);
    ranked.sort((a, b) => b.points - a.points || a.average! - b.average!);
    const top = ranked[0];
    return top
        ? ranked
              .filter((each) => each.points === top.points && each.average === top.average)
              .map((each) => each.seat)
        : [];
}

/** The state once a seat's result is in: the round or the turn may move on. */
function settle(state: ReactionState, now: number): ReactionState {
    const row = state.results[state.round]!;
    const done = row.every((each) => each !== null);
    if (!done) {
        return state.mode === "turns"
            ? { ...state, turn: state.turn + 1, goAt: null }
            : state;
    }
    const hits = row.filter((each): each is number => each! > 0);
    const fastest = Math.min(...hits);
    // Alone there is nobody to take a round from
    const points = state.points.map((held, seat) =>
        state.players > 1 && hits.length && row[seat] === fastest ? held + 1 : held
    );
    const next = { ...state, points, turn: 0 };
    if (state.round + 1 >= ROUNDS) return { ...next, goAt: null, winners: winnersOf(next) };
    const together = state.mode === "together";
    const armed = together ? state.armed + 1 : state.armed;
    return {
        ...next,
        round: state.round + 1,
        goAt: together ? now + PAUSE_MS + delay(state.seed, armed) : null,
        armed
    };
}

const awaited = (state: ReactionState, seat: number) =>
    !state.winners &&
    seat >= 0 &&
    seat < state.players &&
    (state.mode === "together" || state.turn === seat) &&
    state.results[state.round]![seat] === null;

const marked = (state: ReactionState, seat: number, value: number) =>
    state.results.map((row, round) =>
        round === state.round ? row.map((held, at) => (at === seat ? value : held)) : row
    );

/** A player in turns mode says they are ready. */
export function arm(state: ReactionState, seat: number, now: number): ReactionState | null {
    if (state.mode !== "turns" || state.goAt !== null || !awaited(state, seat)) return null;
    const armed = state.armed + 1;
    return {
        ...state,
        armed,
        goAt: now + delay(state.seed, armed),
        last: { seq: (state.last?.seq ?? 0) + 1, event: "armed", seat }
    };
}

/** A press: `ms` after the signal, or null for one before it. */
export function tap(
    state: ReactionState,
    seat: number,
    round: number,
    ms: number | null,
    now: number
): ReactionState | null {
    if (round !== state.round || state.goAt === null || !awaited(state, seat)) return null;
    const foul = ms === null || ms < MIN_MS;
    // A time cannot be claimed before its signal has had that long
    if (!foul && (ms! > WINDOW_MS || now < state.goAt + ms! - SLACK_MS)) return null;
    const results = marked(state, seat, foul ? FOUL : Math.round(ms!));
    const last = {
        seq: (state.last?.seq ?? 0) + 1,
        event: foul ? ("foul" as const) : ("tap" as const),
        seat
    };
    return settle({ ...state, results, last }, now);
}

/** Everyone still awaited when the signal's time is up has missed it. */
export function expire(state: ReactionState, now: number): ReactionState | null {
    const due = dueAt(state);
    if (due === null || now < due) return null;
    let next = state;
    for (let seat = 0; seat < state.players; seat++)
        if (awaited(next, seat)) next = { ...next, results: marked(next, seat, MISS) };
    return settle(next, now);
}

/** The computer's time for the signal now armed. */
export function botMs(state: ReactionState, seat: number, level: "easy" | "hard"): number {
    const random = seeded(`${state.seed}.bot.${state.armed}.${seat}`)();
    return Math.round(level === "easy" ? 340 + random * 220 : 230 + random * 110);
}

export interface ReactionView {
    readonly mode: "together" | "turns";
    readonly round: number;
    readonly rounds: number;
    readonly turn: number;
    /** Until the signal, as of this view; below 0 once it has shown. */
    readonly goInMs: number | null;
    readonly armed: number;
    readonly results: ReactionState["results"];
    readonly points: readonly number[];
    readonly last: ReactionState["last"];
    readonly winners: readonly number[] | null;
}

export const reactionView = (state: ReactionState, now: number): ReactionView => ({
    mode: state.mode,
    round: state.round,
    rounds: ROUNDS,
    turn: state.turn,
    goInMs: state.goAt === null ? null : state.goAt - now,
    armed: state.armed,
    results: state.results,
    points: state.points,
    last: state.last,
    winners: state.winners
});
