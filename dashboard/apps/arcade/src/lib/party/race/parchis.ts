/**
 * Parchis by the Spanish rules, on the 68 square ring: four pawns a player, out
 * of home on a five, captures and arrivals paid in squares, safe squares,
 * barriers and the penalty for a third six.
 *
 * A pawn's progress is -1 at home, 0 to 63 on the ring from its own start, 64
 * to 70 up its own stretch and 71 at the goal.
 */

import * as base from "./types";
import { choice, toggle } from "../rules/options";
import type { HouseRules } from "../rules/options";
import { HOME, freshRace, passTurn, trail, withPawn } from "./track";

export const RING = 68;
export const PAWNS = 4;
export const LAST_RING = 63;
export const GOAL = 71;
export const CAPTURE_BONUS = 20;
export const HOME_BONUS = 10;
/** The twelve safe squares, the four starts among them. */
export const SAFE: ReadonlySet<number> = new Set([5, 12, 17, 22, 29, 34, 39, 46, 51, 56, 63, 68]);

export const PARCHIS_OPTIONS = {
    players: choice("4", "2", "3"),
    dice: choice("one", "two"),
    leave: choice("five", "fiveOrSix"),
    captureBonus: toggle(true),
    homeBonus: toggle(true),
    barriers: toggle(true),
    threeSixes: toggle(true)
};

/** Two players sit across from each other. */
export const colorOf = (seats: number, seat: number, colors?: readonly number[]) =>
    colors?.[seat] ?? (seats === 2 ? seat * 2 : seat);

/** The ring square (1 to 68) a progress stands on, or null off the ring. */
export function ringSquare(
    seats: number,
    seat: number,
    progress: number,
    colors?: readonly number[]
): number | null {
    if (progress < 0 || progress > LAST_RING) return null;
    return ((colorOf(seats, seat, colors) * 17 + 4 + progress) % RING) + 1;
}

/** Who stands where `seat`'s `progress` is, off the ring only its own pawns. */
function occupants(state: base.RaceState, seat: number, progress: number): base.PawnRef[] {
    const seats = state.pawns.length;
    const square = ringSquare(seats, seat, progress, state.colors);
    return state.pawns.flatMap((own, other) =>
        own.flatMap((at, pawn) =>
            (
                square === null
                    ? other === seat && at === progress
                    : ringSquare(seats, other, at, state.colors) === square
            )
                ? [{ seat: other, pawn }]
                : []
        )
    );
}

/** Two pawns of one color on a square: nothing passes. */
function barred(state: base.RaceState, seat: number, progress: number): boolean {
    const there = occupants(state, seat, progress);
    return there.length === 2 && there[0]!.seat === there[1]!.seat;
}

const leaves = (value: number, rules: HouseRules) =>
    value === 5 || (value === 6 && rules.leave === "fiveOrSix");

export interface Planned {
    readonly move: number;
    readonly pawn: number;
    readonly value: number;
    readonly to: number;
    /** The dice it uses, by value; empty for a bonus. */
    readonly uses: readonly number[];
    readonly capture: base.PawnRef | null;
}

/** What landing on `progress` does, or null where the square takes no more. */
function landing(
    state: base.RaceState,
    seat: number,
    progress: number,
    leaving: boolean
): { capture: base.PawnRef | null } | null {
    if (progress === GOAL) return { capture: null };
    const there = occupants(state, seat, progress);
    const rivals = there.filter((each) => each.seat !== seat);
    if (leaving) {
        // A full start makes way only by sending a visitor home
        if (there.length < 2) return { capture: null };
        return rivals.length ? { capture: rivals[rivals.length - 1]! } : null;
    }
    const square = ringSquare(state.pawns.length, seat, progress, state.colors);
    const safe = square === null || SAFE.has(square);
    if (!safe && rivals.length === 1 && there.length === 1) return { capture: rivals[0]! };
    return there.length < 2 ? { capture: null } : null;
}

function plan(
    state: base.RaceState,
    rules: HouseRules,
    pawn: number,
    value: number,
    uses: number[]
): Planned | null {
    const seat = state.turn;
    const from = state.pawns[seat]![pawn]!;
    if (from === HOME) return null;
    const way = trail(from, value, GOAL, "refuse");
    if (!way) return null;
    const to = from + value;
    if (rules.barriers && way.slice(1, -1).some((at) => barred(state, seat, at))) return null;
    const there = landing(state, seat, to, false);
    if (!there) return null;
    return { move: base.encodeMove(pawn, value), pawn, value, to, uses, capture: there.capture };
}

function exits(state: base.RaceState, rules: HouseRules): Planned[] {
    const seat = state.turn;
    const pawn = state.pawns[seat]!.indexOf(HOME);
    if (pawn < 0) return [];
    const there = landing(state, seat, 0, true);
    if (!there) return [];
    const [first, second] = state.pending;
    const sum = second === undefined ? 0 : first! + second;
    const single = state.pending.find((value) => leaves(value, rules));
    // With two dice their sum brings a pawn out too, using both
    const value = single ?? (leaves(sum, rules) ? sum : null);
    if (value === null) return [];
    return [
        {
            move: base.encodeMove(pawn, value),
            pawn,
            value,
            to: 0,
            uses: single === undefined ? [first!, second!] : [value],
            capture: there.capture
        }
    ];
}

/** Every move the seat to play may make, with what each one does. */
export function planned(state: base.RaceState, rules: HouseRules): Planned[] {
    if (state.step !== "move" || state.winner !== null) return [];
    const pawns = state.pawns[state.turn]!;
    const each = (value: number, uses: number[]) =>
        pawns.flatMap((_, pawn) => plan(state, rules, pawn, value, uses) ?? []);
    const bonus = state.bonus[0];
    if (bonus !== undefined) return each(bonus, []);
    // A five has to bring a pawn out where it can
    const out = exits(state, rules);
    if (out.length) return out;
    const all = [...new Set(state.pending)].flatMap((value) => each(value, [value]));
    // A six has to open the seat's own barrier where it can
    if (rules.barriers && state.dice.length === 1 && state.dice[0] === 6) {
        const opening = all.filter((found) => barred(state, state.turn, pawns[found.pawn]!));
        if (opening.length) return opening;
    }
    return all;
}

/** Drops what cannot be moved, and ends the throw once nothing is left. */
function settle(state: base.RaceState, rules: HouseRules): base.RaceState {
    let next = state;
    while (next.bonus.length && !planned(next, rules).length)
        next = { ...next, bonus: next.bonus.slice(1) };
    if (planned(next, rules).length) return next;
    if (next.again) return { ...next, step: "roll", pending: [] };
    return passTurn(next);
}

function start(seats: number, first: number): base.RaceState {
    return freshRace(
        Array.from({ length: seats }, () => Array<number>(PAWNS).fill(HOME)),
        first
    );
}

function roll(state: base.RaceState, faces: readonly number[], rules: HouseRules): base.RaceState {
    const seat = state.turn;
    const double = faces.length === 2 && faces[0] === faces[1];
    const again = double || (faces.length === 1 && faces[0] === 6);
    const streak = again ? state.streak + 1 : 0;
    const thrown: base.RaceState = {
        ...state,
        dice: [...faces],
        rolls: state.rolls + 1,
        ply: state.ply + 1,
        actor: seat,
        trail: [],
        events: ["roll"]
    };
    if (rules.threeSixes && streak === 3) {
        const last = state.last;
        const at = last && last.seat === seat ? state.pawns[seat]![last.pawn]! : HOME;
        // Its own stretch and the goal are out of the penalty's reach
        const caught = at >= 0 && at <= LAST_RING;
        const pawns = caught ? withPawn(state.pawns, seat, last!.pawn, HOME) : state.pawns;
        return passTurn({ ...thrown, pawns, events: ["roll", "penalty"] });
    }
    // With nobody left at home a six is worth seven
    const allOut = !state.pawns[seat]!.includes(HOME);
    const pending = faces.length === 1 && faces[0] === 6 && allOut ? [7] : [...faces];
    const next = settle({ ...thrown, step: "move", pending, bonus: [], again, streak }, rules);
    return next.step === "move" ? next : { ...next, events: ["roll", "stuck"] };
}

function apply(state: base.RaceState, move: number, rules: HouseRules): base.RaceState {
    const found = planned(state, rules).find((each) => each.move === move)!;
    const seat = state.turn;
    const from = state.pawns[seat]![found.pawn]!;
    let pawns = withPawn(state.pawns, seat, found.pawn, found.to);
    const events: base.RaceEvent[] = [from === HOME ? "leave" : "move"];
    const bonus = found.uses.length ? [...state.bonus] : state.bonus.slice(1);
    const pending = [...state.pending];
    for (const used of found.uses) pending.splice(pending.indexOf(used), 1);
    if (found.capture) {
        pawns = withPawn(pawns, found.capture.seat, found.capture.pawn, HOME);
        events.push("capture");
        if (rules.captureBonus) bonus.push(CAPTURE_BONUS);
    }
    if (found.to === GOAL) {
        events.push("home");
        if (rules.homeBonus) bonus.push(HOME_BONUS);
    }
    const moved: base.RaceState = {
        ...state,
        pawns,
        pending,
        bonus,
        last: { seat, pawn: found.pawn },
        trail: from === HOME ? [HOME, 0] : trail(from, found.value, GOAL, "refuse")!,
        ply: state.ply + 1,
        actor: seat,
        events
    };
    if (pawns[seat]!.every((at) => at === GOAL))
        return { ...moved, winner: seat, step: "roll", pending: [], bonus: [] };
    return settle(moved, rules);
}

/** Whether a rival could reach `progress` with its next throw. */
function inDanger(state: base.RaceState, seat: number, progress: number): boolean {
    const seats = state.pawns.length;
    const square = ringSquare(seats, seat, progress, state.colors);
    if (square === null || SAFE.has(square)) return false;
    return state.pawns.some(
        (own, other) =>
            other !== seat &&
            own.some((at) => {
                const theirs = ringSquare(seats, other, at, state.colors);
                if (theirs === null) return false;
                const away = (square - theirs + RING) % RING;
                return away >= 1 && away <= 7 && at + away <= LAST_RING;
            })
    );
}

function score(state: base.RaceState, rules: HouseRules, found: Planned): number {
    const seat = state.turn;
    const from = state.pawns[seat]![found.pawn]!;
    const after = { ...state, pawns: withPawn(state.pawns, seat, found.pawn, found.to) };
    let value = found.value + found.to / 10;
    if (found.capture) value += 100 + state.pawns[found.capture.seat]![found.capture.pawn]!;
    if (from === HOME) value += 60;
    if (found.to === GOAL) value += 80;
    else if (found.to > LAST_RING && from <= LAST_RING) value += 40;
    if (from !== HOME && inDanger(state, seat, from)) value += 30 + from / 2;
    if (inDanger(after, seat, found.to)) value -= 40 + found.to / 2;
    else if (rules.barriers && found.to < GOAL && barred(after, seat, found.to)) value += 10;
    return value;
}

export const parchis: base.RaceRules = {
    options: PARCHIS_OPTIONS,
    start,
    diceCount: (_, rules) => (rules.dice === "two" ? 2 : 1),
    roll,
    moves: (state, rules) => planned(state, rules).map((each) => each.move),
    apply,
    bot(state, rules, level, random) {
        const all = planned(state, rules);
        if (level === "easy") return all[Math.floor(random() * all.length)]!.move;
        const scored = all.map((found) => ({
            move: found.move,
            value: score(state, rules, found)
        }));
        return scored.reduce((best, each) => (each.value > best.value ? each : best)).move;
    }
};
