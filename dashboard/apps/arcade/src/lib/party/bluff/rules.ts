/**
 * Bluffing dice: everyone hides their dice under a cup and bids how many of a
 * face there are on the whole table. The next player bids higher, calls the
 * last bid a lie or, where the house allows, says it is exactly right. Whoever
 * is wrong loses a die, and the last with dice wins.
 *
 * `bluffView` is the one way the dice leave the server: a seat gets its own,
 * everyone else's count, and all of them only once a bid has been called.
 */

import { rollDice } from "../rules/dice";
import { bounded, toggle, type HouseRules, type RuleOptions } from "../rules/options";

export const CUP = 5;

export const BLUFF_OPTIONS: RuleOptions = {
    players: bounded(2, 6, 3),
    wild: toggle(true),
    exact: toggle(true)
};

export interface Bid {
    readonly seat: number;
    readonly count: number;
    readonly face: number;
}

export interface Reveal {
    readonly bid: Bid;
    readonly caller: number;
    readonly kind: "liar" | "exact";
    /** How many of the bid's face there were. */
    readonly found: number;
    /** Who lost a die, or who won one back with an exact call. */
    readonly seat: number;
    readonly change: -1 | 0 | 1;
}

export interface BluffState {
    /** Each seat's dice; none once it is out. */
    readonly dice: readonly (readonly number[])[];
    readonly turn: number;
    readonly bid: Bid | null;
    readonly reveal: Reveal | null;
    /** The cups as they were called, before a die changed hands. */
    readonly shown: readonly (readonly number[])[] | null;
    /** Who opens the next round. */
    readonly opener: number;
    readonly round: number;
    readonly ply: number;
    readonly winners: readonly number[] | null;
}

/** Ones stand for any face, so they are not bid where they are wild. */
export const lowestFace = (rules: HouseRules): number => (rules.wild === false ? 1 : 2);

export const diceLeft = (state: Pick<BluffState, "dice">): number =>
    state.dice.reduce((sum, cup) => sum + cup.length, 0);

/** Whether a bid may follow `held`: more dice, or as many of a higher face. */
export function outbids(
    held: Pick<Bid, "count" | "face"> | null,
    count: number,
    face: number,
    total: number,
    rules: HouseRules
): boolean {
    if (count < 1 || count > total || face < lowestFace(rules) || face > 6) return false;
    return !held || count > held.count || (count === held.count && face > held.face);
}

export const matching = (dice: readonly number[], face: number, rules: HouseRules): number =>
    dice.filter((die) => die === face || (rules.wild !== false && die === 1)).length;

const nextSeat = (dice: readonly (readonly number[])[], from: number): number => {
    for (let step = 1; step <= dice.length; step++) {
        const seat = (from + step) % dice.length;
        if (dice[seat]!.length) return seat;
    }
    return from;
};

const shake = (counts: readonly number[], random: () => number) =>
    counts.map((count) => rollDice(count, random).sort((a, b) => a - b));

export function startBluff(players: number, starter: number, random: () => number): BluffState {
    const opener = starter % players;
    return {
        dice: shake(new Array<number>(players).fill(CUP), random),
        turn: opener,
        bid: null,
        reveal: null,
        shown: null,
        opener,
        round: 1,
        ply: 0,
        winners: null
    };
}

export interface BluffAction {
    readonly do: "bid" | "liar" | "exact" | "next";
    readonly count?: number;
    readonly face?: number;
}

/** The state after `seat` acts, or null where it may not. */
export function bluffAct(
    state: BluffState,
    seat: number,
    action: BluffAction,
    rules: HouseRules,
    random: () => number
): BluffState | null {
    if (state.winners !== null || seat < 0 || seat >= state.dice.length) return null;
    const ply = state.ply + 1;
    if (action.do === "next") {
        // Anyone at the table may shake the cups once the dice have been seen
        if (!state.reveal) return null;
        const counts = state.dice.map((cup) => cup.length);
        return {
            ...state,
            dice: shake(counts, random),
            turn: state.opener,
            bid: null,
            reveal: null,
            shown: null,
            round: state.round + 1,
            ply
        };
    }
    if (state.reveal || seat !== state.turn) return null;
    const { bid } = state;
    if (action.do === "bid") {
        const { count, face } = action;
        if (count === undefined || face === undefined) return null;
        if (!outbids(bid, count, face, diceLeft(state), rules)) return null;
        return { ...state, bid: { seat, count, face }, turn: nextSeat(state.dice, seat), ply };
    }
    if (!bid || (action.do === "exact" && rules.exact === false)) return null;
    const found = matching(state.dice.flat(), bid.face, rules);
    let hit = seat;
    let change: -1 | 0 | 1 = -1;
    if (action.do === "liar") hit = found >= bid.count ? seat : bid.seat;
    // A full cup gets nothing back
    else if (found === bid.count) change = state.dice[seat]!.length < CUP ? 1 : 0;
    const after = state.dice.map((cup, each) => {
        if (each !== hit || change === 0) return cup;
        return change === 1 ? [...cup, 1] : cup.slice(1);
    });
    const alive = after.flatMap((cup, each) => (cup.length ? [each] : []));
    const opener = after[hit]!.length ? hit : nextSeat(after, hit);
    return {
        ...state,
        dice: after,
        shown: state.dice,
        reveal: { bid, caller: seat, kind: action.do, found, seat: hit, change },
        opener,
        turn: opener,
        ply,
        winners: alive.length === 1 ? alive : null
    };
}

export interface BluffView {
    /** How many dice each seat has. */
    readonly counts: readonly number[];
    /** The viewer's dice, and every seat's once a bid is called. Null is hidden. */
    readonly dice: readonly (readonly number[] | null)[];
    readonly total: number;
    readonly turn: number;
    readonly bid: Bid | null;
    readonly reveal: Reveal | null;
    readonly round: number;
    readonly ply: number;
    readonly winners: readonly number[] | null;
}

export function bluffView(state: BluffState, seat: number | null): BluffView {
    const table = state.shown ?? state.dice;
    return {
        counts: state.dice.map((cup) => cup.length),
        dice: table.map((cup, each) => (state.reveal || each === seat ? cup : null)),
        total: diceLeft(state),
        turn: state.turn,
        bid: state.bid,
        reveal: state.reveal,
        round: state.round,
        ply: state.ply,
        winners: state.winners
    };
}

/** The chance that at least `need` of `dice` unseen dice show a face. */
export function atLeast(need: number, dice: number, chance: number): number {
    if (need <= 0) return 1;
    let term = (1 - chance) ** dice;
    let below = 0;
    for (let hits = 0; hits < need && hits <= dice; hits++) {
        below += term;
        term *= ((dice - hits) / (hits + 1)) * (chance / (1 - chance));
    }
    return Math.max(0, 1 - below);
}

/**
 * The computer's call, from its own dice and the counts alone: it calls a bid
 * it finds unlikely, otherwise raises to the likeliest bid, now and then
 * bidding a face it does not hold.
 */
export function bluffBot(
    view: BluffView,
    seat: number,
    level: "easy" | "hard",
    rules: HouseRules,
    random: () => number = Math.random
): BluffAction | null {
    if (view.winners !== null) return null;
    if (view.reveal) return { do: "next" };
    if (view.turn !== seat) return null;
    const own = view.dice[seat] ?? [];
    const unseen = view.total - own.length;
    const chance = (face: number) => (rules.wild !== false && face !== 1 ? 1 / 3 : 1 / 6);
    const likely = (count: number, face: number) =>
        atLeast(count - matching(own, face, rules), unseen, chance(face));
    const { bid } = view;
    if (bid) {
        const odds = likely(bid.count, bid.face);
        const doubt = level === "hard" ? 0.42 : 0.2 + random() * 0.2;
        const exactly = odds - likely(bid.count + 1, bid.face);
        if (rules.exact !== false && level === "hard" && exactly > 0.4 && odds < 0.65)
            return { do: "exact" };
        if (odds < doubt) return { do: "liar" };
    }
    const raises: { count: number; face: number; odds: number }[] = [];
    for (let count = bid?.count ?? 1; count <= view.total; count++)
        for (let face = lowestFace(rules); face <= 6; face++)
            if (outbids(bid, count, face, view.total, rules))
                raises.push({ count, face, odds: likely(count, face) });
    if (!raises.length) return { do: "liar" };
    const open = raises.filter((each) => each.odds >= 0.5);
    let pick: (typeof raises)[number] | undefined;
    // Small raises only when bluffing or cornered: a huge jump fools nobody
    const near = raises.filter((each) => each.count <= raises[0]!.count + 1);
    if (random() < (level === "hard" ? 0.15 : 0.3)) {
        const maybe = near.filter((each) => each.odds >= 0.25);
        pick = maybe[Math.floor(random() * maybe.length)];
    } else if (!bid && open.length) {
        // Opening: on the face it holds most of, as high as is still safe to say
        pick = open.reduce((best, each) =>
            matching(own, each.face, rules) >= matching(own, best.face, rules) ? each : best
        );
    }
    pick ??= near.reduce((best, each) => (each.odds > best.odds ? each : best));
    return { do: "bid", count: pick.count, face: pick.face };
}
