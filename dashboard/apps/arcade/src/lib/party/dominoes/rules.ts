/**
 * Dominoes with the double-six set, for two to four players or two pairs. Pure
 * state and rules: the hands and the stock stay with whoever runs the match, and
 * each viewer is sent only their own tiles until a round is counted.
 */

import { freshSeed, shuffled, type Seed } from "../cards/random";
import { choice, toggle, type HouseRules, type RuleOptions } from "../rules/options";

export const HAND = 7;

export const DOMINOES_OPTIONS: RuleOptions = {
    players: choice("2", "3", "4"),
    teams: { ...toggle(false), when: ["players", "4"] },
    mode: choice("block", "draw"),
    target: choice("100", "50", "150", "200")
};

export type Tile = readonly [number, number];
/** The 28 tiles; a tile is named by its place here. */
export const TILES: readonly Tile[] = Array.from({ length: 7 }, (_, low) =>
    Array.from({ length: 7 - low }, (_, more) => [low, low + more] as const)
).flat();

export const pips = (tile: number): number => TILES[tile]![0] + TILES[tile]![1];
export const isDouble = (tile: number): boolean => TILES[tile]![0] === TILES[tile]![1];

export type End = "left" | "right";

/** A tile as it lies in the chain, `a` toward the left end. */
export interface Laid {
    readonly tile: number;
    readonly a: number;
    readonly b: number;
}

export type DominoEvent = "lay" | "draw" | "pass" | "out" | "locked";

export interface Result {
    readonly by: "out" | "locked";
    /** The seats of the side that took the round; none where it was tied. */
    readonly seats: readonly number[];
    readonly points: number;
}

export interface DominoesState {
    readonly hands: readonly (readonly number[])[];
    readonly stock: readonly number[];
    readonly chain: readonly Laid[];
    readonly turn: number;
    readonly starter: number;
    /** `scored`: the round is counted and the next one waits to be dealt. */
    readonly step: "play" | "scored";
    /** The tile the first round must open with. */
    readonly opener: number | null;
    readonly teams: boolean;
    /** Each side's points over the set: a side is a seat, or a pair. */
    readonly points: readonly number[];
    readonly round: number;
    readonly result: Result | null;
    readonly winners: readonly number[] | null;
    /** The seats that passed since a tile was last laid. */
    readonly passed: readonly number[];
    readonly ply: number;
    readonly last: { readonly seq: number; readonly event: DominoEvent } | null;
}

export const sideOf = (state: Pick<DominoesState, "teams">, seat: number): number =>
    state.teams ? seat % 2 : seat;

const seatsOf = (state: Pick<DominoesState, "teams" | "hands">, side: number): number[] =>
    state.hands.map((_, seat) => seat).filter((seat) => sideOf(state, seat) === side);

/** The highest double held, or else the heaviest tile: who opens a set. */
function opening(hands: readonly (readonly number[])[]): { seat: number; tile: number } {
    const weight = (tile: number) => (isDouble(tile) ? 100 : 0) + pips(tile);
    let best = { seat: 0, tile: hands[0]![0]! };
    for (const [seat, hand] of hands.entries())
        for (const tile of hand) if (weight(tile) > weight(best.tile)) best = { seat, tile };
    return best;
}

export function startDominoes(
    rules: HouseRules,
    seats: number,
    seed: Seed = freshSeed(),
    carried?: {
        readonly points: readonly number[];
        readonly round: number;
        readonly starter: number;
        readonly ply: number;
        readonly last: DominoesState["last"];
    }
): DominoesState {
    const mixed = shuffled(
        TILES.map((_, tile) => tile),
        seed,
        0
    );
    const hands = Array.from({ length: seats }, (_, seat) =>
        mixed.slice(seat * HAND, (seat + 1) * HAND)
    );
    const teams = rules.teams === true && seats === 4;
    const first = carried ? { seat: carried.starter, tile: null } : opening(hands);
    return {
        hands,
        stock: mixed.slice(seats * HAND),
        chain: [],
        turn: first.seat,
        starter: first.seat,
        step: "play",
        opener: first.tile,
        teams,
        points: carried?.points ?? Array<number>(teams ? 2 : seats).fill(0),
        round: carried?.round ?? 1,
        result: null,
        winners: null,
        passed: [],
        ply: carried?.ply ?? 0,
        last: carried?.last ?? null
    };
}

export const ends = (chain: readonly Laid[]): readonly [number, number] | null =>
    chain.length ? [chain[0]!.a, chain.at(-1)!.b] : null;

export interface Play {
    readonly tile: number;
    readonly end: End;
}

/** Every way `hand` may be laid on the chain. */
export function playsFor(
    chain: readonly Laid[],
    hand: readonly number[],
    opener: number | null = null
): Play[] {
    const open = ends(chain);
    if (!open)
        return hand
            .filter((tile) => opener === null || tile === opener)
            .map((tile) => ({ tile, end: "right" as const }));
    return hand.flatMap((tile) =>
        (["left", "right"] as const)
            .filter((end) => TILES[tile]!.includes(open[end === "left" ? 0 : 1]))
            .map((end) => ({ tile, end }))
    );
}

/** The chain with a tile on that end, turned to match. */
export function lay(chain: readonly Laid[], tile: number, end: End): Laid[] {
    const [x, y] = TILES[tile]!;
    const open = ends(chain);
    if (!open) return [{ tile, a: x, b: y }];
    if (end === "left") {
        const value = open[0];
        return [{ tile, a: x === value ? y : x, b: value }, ...chain];
    }
    const value = open[1];
    return [...chain, { tile, a: value, b: x === value ? y : x }];
}

export interface Options {
    readonly plays: readonly Play[];
    readonly draw: boolean;
    readonly pass: boolean;
}

const NOTHING: Options = { plays: [], draw: false, pass: false };

export function optionsFor(state: DominoesState, seat: number, rules: HouseRules): Options {
    if (state.step !== "play" || state.turn !== seat) return NOTHING;
    const plays = playsFor(state.chain, state.hands[seat]!, state.opener);
    const draw = !plays.length && rules.mode === "draw" && state.stock.length > 0;
    return { plays, draw, pass: !plays.length && !draw };
}

export const handPips = (hand: readonly number[]): number =>
    hand.reduce((sum, tile) => sum + pips(tile), 0);

/** Counts a round that somebody went out of (`out`), or that nobody can go on. */
function score(state: DominoesState, out: number | null, rules: HouseRules): DominoesState {
    const held = state.points.map((_, side) =>
        seatsOf(state, side).reduce((sum, seat) => sum + handPips(state.hands[seat]!), 0)
    );
    let side: number | null = out === null ? null : sideOf(state, out);
    if (side === null) {
        // Locked: the lowest count takes it, and a tie takes nothing
        const low = Math.min(...held);
        side = held.filter((each) => each === low).length === 1 ? held.indexOf(low) : null;
    }
    const gained =
        side === null ? 0 : held.reduce((sum, each, at) => (at === side ? sum : sum + each), 0);
    const points = state.points.map((each, at) => (at === side ? each + gained : each));
    const by = out === null ? "locked" : "out";
    const seats = side === null ? [] : seatsOf(state, side);
    return {
        ...state,
        step: "scored",
        points,
        result: { by, seats, points: gained },
        winners: side !== null && points[side]! >= Number(rules.target) ? seats : null,
        last: { seq: (state.last?.seq ?? 0) + 1, event: by }
    };
}

/** Whether nobody can ever lay another tile. */
const locked = (state: DominoesState, rules: HouseRules): boolean =>
    (rules.mode !== "draw" || !state.stock.length) &&
    state.hands.every((hand) => !playsFor(state.chain, hand).length);

/** Who leads the round after one just counted. */
function nextStarter(state: DominoesState): number {
    const seats = state.result!.seats;
    if (!seats.length) return (state.starter + 1) % state.hands.length;
    // Whoever went out, or the lightest hand of the side that took a lock
    return [...seats].sort((a, b) => handPips(state.hands[a]!) - handPips(state.hands[b]!))[0]!;
}

export type DominoAction =
    | { readonly do: "play"; readonly tile?: number; readonly end?: End }
    | { readonly do: "draw" | "pass" | "next" };

export function actDominoes(
    state: DominoesState,
    seat: number,
    action: DominoAction,
    rules: HouseRules,
    seed: Seed = freshSeed()
): DominoesState | null {
    if (seat < 0 || seat >= state.hands.length || state.winners) return null;
    if (action.do === "next") {
        if (state.step !== "scored") return null;
        return startDominoes(rules, state.hands.length, seed, {
            points: state.points,
            round: state.round + 1,
            starter: nextStarter(state),
            ply: state.ply + 1,
            last: state.last
        });
    }
    const options = optionsFor(state, seat, rules);
    const after = (event: DominoEvent) => ({
        ply: state.ply + 1,
        last: { seq: (state.last?.seq ?? 0) + 1, event }
    });
    const following = (seat + 1) % state.hands.length;
    const hand = state.hands[seat]!;
    const handsWith = (next: readonly number[]) =>
        state.hands.map((each, at) => (at === seat ? next : each));
    if (action.do === "draw") {
        if (!options.draw) return null;
        const next: DominoesState = {
            ...state,
            ...after("draw"),
            hands: handsWith([...hand, state.stock[0]!]),
            stock: state.stock.slice(1)
        };
        return locked(next, rules) ? score(next, null, rules) : next;
    }
    if (action.do === "pass") {
        if (!options.pass) return null;
        return {
            ...state,
            ...after("pass"),
            turn: following,
            passed: [...state.passed, seat]
        };
    }
    if (action.do !== "play") return null;
    const play = options.plays.find(
        (each) => each.tile === action.tile && (!state.chain.length || each.end === action.end)
    );
    if (!play) return null;
    const next: DominoesState = {
        ...state,
        ...after("lay"),
        hands: handsWith(hand.filter((tile) => tile !== play.tile)),
        chain: lay(state.chain, play.tile, play.end),
        opener: null,
        turn: following,
        passed: []
    };
    if (!next.hands[seat]!.length) return score(next, seat, rules);
    return locked(next, rules) ? score(next, null, rules) : next;
}

/** The computer's move: at random when easy; when hard, it sheds weight and
 *  doubles first and keeps as many answers in hand as it can. */
export function dominoBot(
    state: DominoesState,
    seat: number,
    rules: HouseRules,
    level: "easy" | "hard",
    random: () => number
): DominoAction | null {
    const { plays, draw, pass } = optionsFor(state, seat, rules);
    if (draw) return { do: "draw" };
    if (pass) return { do: "pass" };
    if (!plays.length) return null;
    const action = (play: Play): DominoAction => ({ do: "play", ...play });
    if (level === "easy") return action(plays[Math.floor(random() * plays.length)]!);
    const hand = state.hands[seat]!;
    const worth = (play: Play) => {
        const open = ends(lay(state.chain, play.tile, play.end))!;
        const answers = hand.filter(
            (tile) => tile !== play.tile && open.some((value) => TILES[tile]!.includes(value))
        ).length;
        return pips(play.tile) + (isDouble(play.tile) ? 6 : 0) + answers * 4;
    };
    return action(plays.reduce((best, play) => (worth(play) > worth(best) ? play : best)));
}

export interface DominoesView
    extends Omit<DominoesState, "hands" | "stock" | "opener" | "starter"> {
    /** The viewer's own tiles. */
    readonly hand: readonly number[];
    readonly counts: readonly number[];
    /** Every hand, once the round is counted. */
    readonly shown: readonly (readonly number[])[] | null;
    readonly stockSize: number;
    readonly options: Options;
}

export function dominoesView(
    state: DominoesState,
    seat: number | null,
    rules: HouseRules
): DominoesView {
    const { hands, stock, opener: _opener, starter: _starter, ...shared } = state;
    return {
        ...shared,
        hand: seat === null ? [] : (hands[seat] ?? []),
        counts: hands.map((hand) => hand.length),
        shown: state.step === "scored" ? hands : null,
        stockSize: stock.length,
        options: seat === null ? NOTHING : optionsFor(state, seat, rules)
    };
}
