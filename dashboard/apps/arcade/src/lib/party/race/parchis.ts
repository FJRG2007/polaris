/**
 * Parchis by the Spanish rules: four pawns a player, out of home on a five,
 * captures and arrivals paid in squares, safe squares, barriers and the penalty
 * for a third six. The board grows with the table: an arm of 17 squares for each
 * color, so four (the 68 square ring), six or eight of them.
 *
 * A pawn's progress is -1 at home, then the ring from its own start up to
 * `lastRing` (63 on four arms), seven squares up its own stretch and the goal.
 */

import * as base from "./types";
import { choice, toggle } from "../rules/options";
import type { HouseRules, RuleOptions } from "../rules/options";
import { HOME, comeIn, freshRace, passTurn, trail, withPawn } from "./track";

export const PAWNS = 4;
export const ARM = 17;
export const CAPTURE_BONUS = 20;
export const HOME_BONUS = 10;

export interface ParchisBoard {
    readonly arms: number;
    readonly ring: number;
    readonly lastRing: number;
    readonly goal: number;
    /** Three safe squares an arm, its color's start among them. */
    readonly safe: ReadonlySet<number>;
}

function makeBoard(arms: number): ParchisBoard {
    const ring = arms * ARM;
    const safe = new Set(
        Array.from({ length: arms }, (_, arm) => [5, 12, ARM].map((each) => arm * ARM + each)).flat()
    );
    return { arms, ring, lastRing: ring - 5, goal: ring + 3, safe };
}

const BOARDS = { 4: makeBoard(4), 6: makeBoard(6), 8: makeBoard(8) } as const;

/** The smallest board with a color for every seat. */
export const armsFor = (seats: number) => (seats <= 4 ? 4 : seats <= 6 ? 6 : 8);
export const boardOf = (seats: number): ParchisBoard => BOARDS[armsFor(seats)];

/** The classic four arm board. */
export const { ring: RING, lastRing: LAST_RING, goal: GOAL, safe: SAFE } = BOARDS[4];

export const PARCHIS_OPTIONS: RuleOptions = {
    players: choice("4", "2", "3", "5", "6", "7", "8"),
    dice: choice("one", "two"),
    leave: choice("five", "fiveOrSix"),
    startOut: choice("0", "1", "2", "4"),
    captureBonus: toggle(true),
    splitBonus: { ...toggle(false), requires: "captureBonus" },
    homeBonus: toggle(true),
    barriers: toggle(true),
    doublesOpen: { ...toggle(false), requires: "barriers", when: ["dice", "two"] },
    captureAtExit: toggle(false),
    threeSixes: toggle(true),
    // The usual table rule: with every pawn out, a six counts twelve
    allOutSix: choice("twelve", "seven"),
    teams: toggle(false)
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
    const { ring, lastRing } = boardOf(seats);
    if (progress < 0 || progress > lastRing) return null;
    return ((colorOf(seats, seat, colors) * ARM + 4 + progress) % ring) + 1;
}

/** The seat across the table, where the match is played in pairs. */
export function partnerOf(seats: number, seat: number, rules: HouseRules): number | null {
    return rules.teams && seats >= 4 && seats % 2 === 0 ? (seat + seats / 2) % seats : null;
}

/** Whose pawns the seat to play moves: its partner's once all of its own are in. */
export function moverOf(state: base.RaceState, rules: HouseRules): number {
    const seats = state.pawns.length;
    const partner = partnerOf(seats, state.turn, rules);
    const done = state.pawns[state.turn]!.every((at) => at === boardOf(seats).goal);
    return partner !== null && done ? partner : state.turn;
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
    return there.length >= 2 && there.every((each) => each.seat === there[0]!.seat);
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
    /** Half of a capture's squares: the other half stays to be moved. */
    readonly split?: boolean;
    readonly capture: base.PawnRef | null;
}

/** What landing on `progress` does, or null where the square takes no more. */
function landing(
    state: base.RaceState,
    seat: number,
    progress: number,
    leaving: boolean,
    rules: HouseRules
): { capture: base.PawnRef | null } | null {
    const board = boardOf(state.pawns.length);
    if (progress === board.goal) return { capture: null };
    const there = occupants(state, seat, progress);
    const rivals = there.filter((each) => each.seat !== seat);
    if (leaving) {
        // A full start makes way only by sending a visitor home, unless the
        // house lets every exit capture
        if (rules.captureAtExit && rivals.length) return { capture: rivals[rivals.length - 1]! };
        if (there.length < 2) return { capture: null };
        return rivals.length ? { capture: rivals[rivals.length - 1]! } : null;
    }
    const square = ringSquare(state.pawns.length, seat, progress, state.colors);
    const safe = square === null || board.safe.has(square);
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
    const seat = moverOf(state, rules);
    const from = state.pawns[seat]![pawn]!;
    if (from === HOME) return null;
    const way = trail(from, value, boardOf(state.pawns.length).goal, "refuse");
    if (!way) return null;
    const to = from + value;
    if (rules.barriers && way.slice(1, -1).some((at) => barred(state, seat, at))) return null;
    const there = landing(state, seat, to, false, rules);
    if (!there) return null;
    return { move: base.encodeMove(pawn, value), pawn, value, to, uses, capture: there.capture };
}

function exits(state: base.RaceState, rules: HouseRules): Planned[] {
    const seat = moverOf(state, rules);
    const pawn = state.pawns[seat]!.indexOf(HOME);
    if (pawn < 0) return [];
    const there = landing(state, seat, 0, true, rules);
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
    const mover = moverOf(state, rules);
    const pawns = state.pawns[mover]!;
    const each = (value: number, uses: number[]) =>
        pawns.flatMap((_, pawn) => plan(state, rules, pawn, value, uses) ?? []);
    const bonus = state.bonus[0];
    if (bonus !== undefined) {
        const whole = each(bonus, []);
        if (!rules.splitBonus || bonus !== CAPTURE_BONUS) return whole;
        return [...whole, ...each(bonus / 2, []).map((found) => ({ ...found, split: true }))];
    }
    // A five has to bring a pawn out where it can
    const out = exits(state, rules);
    if (out.length) return out;
    const all = [...new Set(state.pending)].flatMap((value) => each(value, [value]));
    // A six, or a double where the house says so, has to open the own barrier
    const opens =
        state.dice.length === 1
            ? state.dice[0] === 6
            : Boolean(rules.doublesOpen) &&
              state.dice[0] === state.dice[1] &&
              state.pending.length === 2;
    if (rules.barriers && opens) {
        const opening = all.filter((found) => barred(state, mover, pawns[found.pawn]!));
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

function start(seats: number, first: number, rules?: HouseRules): base.RaceState {
    const out = Number(rules?.startOut ?? 0);
    return freshRace(
        Array.from({ length: seats }, () =>
            Array.from({ length: PAWNS }, (_, pawn) => (pawn < out ? 0 : HOME))
        ),
        first
    );
}

function roll(state: base.RaceState, faces: readonly number[], rules: HouseRules): base.RaceState {
    const seat = state.turn;
    const mover = moverOf(state, rules);
    const { lastRing } = boardOf(state.pawns.length);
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
        const at = last && last.seat === mover ? state.pawns[mover]![last.pawn]! : HOME;
        // Its own stretch and the goal are out of the penalty's reach
        const caught = at >= 0 && at <= lastRing;
        const pawns = caught ? withPawn(state.pawns, mover, last!.pawn, HOME) : state.pawns;
        return passTurn({ ...thrown, pawns, events: ["roll", "penalty"] });
    }
    // With nobody left at home a six is worth more
    const allOut = !state.pawns[mover]!.includes(HOME);
    const six = rules.allOutSix === "twelve" ? 12 : 7;
    const pending = faces.length === 1 && faces[0] === 6 && allOut ? [six] : [...faces];
    const next = settle({ ...thrown, step: "move", pending, bonus: [], again, streak }, rules);
    return next.step === "move" ? next : { ...next, events: ["roll", "stuck"] };
}

function apply(state: base.RaceState, move: number, rules: HouseRules): base.RaceState {
    const found = planned(state, rules).find((each) => each.move === move)!;
    const actor = state.turn;
    const seat = moverOf(state, rules);
    const { goal } = boardOf(state.pawns.length);
    const from = state.pawns[seat]![found.pawn]!;
    let pawns = withPawn(state.pawns, seat, found.pawn, found.to);
    const events: base.RaceEvent[] = [from === HOME ? "leave" : "move"];
    const bonus = found.uses.length
        ? [...state.bonus]
        : found.split
          ? [found.value, ...state.bonus.slice(1)]
          : state.bonus.slice(1);
    const pending = [...state.pending];
    for (const used of found.uses) pending.splice(pending.indexOf(used), 1);
    if (found.capture) {
        pawns = withPawn(pawns, found.capture.seat, found.capture.pawn, HOME);
        events.push("capture");
        if (rules.captureBonus) bonus.push(CAPTURE_BONUS);
    }
    if (found.to === goal) {
        events.push("home");
        if (rules.homeBonus) bonus.push(HOME_BONUS);
    }
    // Two of one color now share a square, and nothing gets past
    if (rules.barriers && found.to < goal && barred({ ...state, pawns }, seat, found.to))
        events.push("barrier");
    const moved: base.RaceState = {
        ...state,
        pawns,
        pending,
        bonus,
        last: { seat, pawn: found.pawn },
        captured: found.capture,
        trail: from === HOME ? [HOME, 0] : trail(from, found.value, goal, "refuse")!,
        ply: state.ply + 1,
        actor,
        events
    };
    const done = (who: number) => pawns[who]!.every((at) => at === goal);
    const partner = partnerOf(pawns.length, seat, rules);
    // A pair wins together, so there are no places to play for
    if (partner === null && done(seat)) return comeIn(moved, actor, rules.finish === "ranking");
    if (partner !== null && done(seat) && done(partner)) {
        const winners = [actor, partnerOf(pawns.length, actor, rules)!];
        return { ...moved, winner: actor, winners, step: "roll", pending: [], bonus: [] };
    }
    return settle(moved, rules);
}

/** Whether a rival could reach `progress` with its next throw. */
function inDanger(state: base.RaceState, seat: number, progress: number): boolean {
    const seats = state.pawns.length;
    const { ring, lastRing, safe } = boardOf(seats);
    const square = ringSquare(seats, seat, progress, state.colors);
    if (square === null || safe.has(square)) return false;
    return state.pawns.some(
        (own, other) =>
            other !== seat &&
            own.some((at) => {
                const theirs = ringSquare(seats, other, at, state.colors);
                if (theirs === null) return false;
                const away = (square - theirs + ring) % ring;
                return away >= 1 && away <= 7 && at + away <= lastRing;
            })
    );
}

function score(state: base.RaceState, rules: HouseRules, found: Planned): number {
    const seat = moverOf(state, rules);
    const { goal, lastRing } = boardOf(state.pawns.length);
    const from = state.pawns[seat]![found.pawn]!;
    const after = { ...state, pawns: withPawn(state.pawns, seat, found.pawn, found.to) };
    let value = found.value + found.to / 10;
    if (found.capture) {
        const worth = 100 + state.pawns[found.capture.seat]![found.capture.pawn]!;
        value += found.capture.seat === partnerOf(state.pawns.length, seat, rules) ? -worth : worth;
    }
    if (from === HOME) value += 60;
    if (found.to === goal) value += 80;
    else if (found.to > lastRing && from <= lastRing) value += 40;
    if (from !== HOME && inDanger(state, seat, from)) value += 30 + from / 2;
    if (inDanger(after, seat, found.to)) value -= 40 + found.to / 2;
    else if (rules.barriers && found.to < goal && barred(after, seat, found.to)) value += 10;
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
