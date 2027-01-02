/**
 * Prism Rush: shed your hand by matching the color or the mark of the card on
 * top. Pure state and rules; whoever runs the match holds the state, and every
 * screen is sent only what `shedView` gives its seat.
 */

import * as table from "../cards/table";
import { TARGET_POINTS } from "./options";
import type { HouseRules } from "../rules/options";
import { DECK, points, type CardColor } from "./cards";
import { freshSeed, type Seed } from "../cards/random";

/** The penalty for being caught with one card and no call. */
export const CATCH_PENALTY = 2;
/** What a failed challenge costs on top of the cards owed. */
export const CHALLENGE_PENALTY = 2;

export type ShedEvent =
    | "deal"
    | "play"
    | "jump"
    | "skip"
    | "reverse"
    | "penalty"
    | "draw"
    | "pass"
    | "reshuffle"
    | "swap"
    | "rotate"
    | "call"
    | "catch"
    | "bluff"
    | "honest"
    | "round";

/** Cards owed by the seat to play, which may answer them. */
export interface Pending {
    readonly count: number;
    readonly face: "two" | "four";
    /** Who played the last of them. */
    readonly by: number;
    /** For a four: whether they held a card of the color it replaced. */
    readonly bluff: boolean;
}

export interface ShedState {
    /** The seats that have come in, first first. */
    readonly finished?: readonly number[];
    readonly table: table.Table;
    readonly turn: number;
    readonly direction: table.Direction;
    /** The color to match: the top card's, or the one named for a wild. */
    readonly color: CardColor;
    /** `drawn`: the seat to play just drew a card it may play. */
    readonly step: "play" | "drawn" | "scored";
    readonly drawn: number | null;
    readonly pending: Pending | null;
    /** The seat down to one card that did not call, until the next move. */
    readonly exposed: number | null;
    readonly called: readonly boolean[];
    /** Each seat's points, over the rounds of a match. */
    readonly points: readonly number[];
    readonly round: number;
    /** Who went out in the round just scored. */
    readonly roundWinner: number | null;
    /** Who won the match. */
    readonly winner: number | null;
    /** Moves in a row that could neither play nor draw. */
    readonly stuck: number;
    readonly ply: number;
    readonly events: readonly ShedEvent[];
    /** Whose move the events are about, and who it was done to. */
    readonly actor: number;
    readonly target: number | null;
}

export type CardAction =
    | {
          readonly type: "card";
          readonly do: "play";
          readonly card: number;
          readonly color?: CardColor;
          /** With 7-0, whose hand a seven takes. */
          readonly target?: number;
      }
    | {
          readonly type: "card";
          readonly do: "draw" | "pass" | "take" | "challenge" | "call" | "catch" | "next";
      };

const top = (state: ShedState) => DECK[state.table.discard.at(-1)!]!;

/** A round dealt, its first card a number. */
export function startRound(
    seats: number,
    first: number,
    rules: HouseRules,
    seed: Seed = freshSeed(),
    carried?: {
        readonly points: readonly number[];
        readonly round: number;
        /** Seats that took their place on points: dealt no more cards. */
        readonly finished?: readonly number[];
    }
): ShedState {
    const dealt = table.deal(DECK.length, seats, Number(rules.cards), seed);
    const at = dealt.draw.findIndex((card) => {
        const { color, face } = DECK[card]!;
        return color !== null && face.length === 1;
    });
    const open = dealt.draw[at]!;
    const placed = carried?.finished ?? [];
    let turn = first % seats;
    while (placed.includes(turn)) turn = (turn + 1) % seats;
    return {
        table: {
            ...dealt,
            hands: dealt.hands.map((hand, seat) => (placed.includes(seat) ? [] : hand)),
            draw: [
                ...dealt.draw.filter((_, index) => index !== at),
                ...placed.flatMap((seat) => dealt.hands[seat]!)
            ],
            discard: [open]
        },
        ...(placed.length ? { finished: placed } : {}),
        turn,
        direction: 1,
        color: DECK[open]!.color!,
        step: "play",
        drawn: null,
        pending: null,
        exposed: null,
        called: Array<boolean>(seats).fill(false),
        points: carried?.points ?? Array<number>(seats).fill(0),
        round: carried?.round ?? 1,
        roundWinner: null,
        winner: null,
        stuck: 0,
        ply: 0,
        events: ["deal"],
        actor: turn,
        target: null
    };
}

/** Whether `card` may be laid by the seat to play. */
function fits(state: ShedState, seat: number, card: number, rules: HouseRules): boolean {
    const { color, face } = DECK[card]!;
    const owed = state.pending;
    if (owed) {
        if (face === "two")
            return owed.face === "two"
                ? rules.stackTwo === true
                : rules.twoOnFour === true && color === state.color;
        if (face === "four")
            return owed.face === "four" ? rules.stackFour === true : rules.fourOnTwo === true;
        return false;
    }
    if (face === "wild") return true;
    // Without the challenge nobody can call a bluff, so there is none to make
    if (face === "four")
        return (
            rules.challenge === true ||
            !state.table.hands[seat]!.some((each) => DECK[each]!.color === state.color)
        );
    return color === state.color || face === top(state).face;
}

/** Whether `card` is the very card on top, so may be thrown in out of turn. */
function jumps(state: ShedState, card: number, rules: HouseRules): boolean {
    if (rules.jumpIn !== true || state.step !== "play") return false;
    const mine = DECK[card]!;
    const shown = top(state);
    if (mine.color === null || mine.color !== shown.color || mine.face !== shown.face) return false;
    return !state.pending || (mine.face === "two" && rules.stackTwo === true);
}

export interface Options {
    readonly playable: readonly number[];
    readonly draw: boolean;
    readonly pass: boolean;
    readonly take: boolean;
    readonly challenge: boolean;
    readonly call: boolean;
    readonly catch: boolean;
    readonly next: boolean;
}

const NOTHING: Options = {
    playable: [],
    draw: false,
    pass: false,
    take: false,
    challenge: false,
    call: false,
    catch: false,
    next: false
};

/** Everything `seat` may do right now. */
export function options(state: ShedState, seat: number, rules: HouseRules): Options {
    const hand = state.table.hands[seat];
    if (!hand || state.winner !== null) return NOTHING;
    if (state.step === "scored") return { ...NOTHING, next: true };
    const mine = state.turn === seat;
    const playable = mine
        ? state.step === "drawn"
            ? hand.filter((card) => card === state.drawn)
            : hand.filter((card) => fits(state, seat, card, rules) || jumps(state, card, rules))
        : hand.filter((card) => jumps(state, card, rules));
    return {
        playable,
        draw: mine && state.step === "play" && !state.pending,
        pass: mine && state.step === "drawn" && rules.forcePlay !== true,
        take: mine && state.pending !== null,
        challenge: mine && state.pending?.face === "four" && rules.challenge === true,
        call:
            state.exposed === seat ||
            (!state.called[seat] && hand.length === 2 && playable.length > 0),
        catch: state.exposed !== null && state.exposed !== seat,
        next: false
    };
}

/** A move under way: the state being changed. */
type Draft = { -readonly [K in keyof ShedState]: ShedState[K] } & { events: ShedEvent[] };

/** Gives `seat` cards; anyone who takes cards has to call again. */
function give(next: Draft, seat: number, count: number): number[] {
    const taken = table.drawCards(next.table, seat, count);
    next.table = taken.table;
    if (taken.reshuffled) next.events.push("reshuffle");
    if (taken.drawn.length) {
        next.called = next.called.map((was, at) => (at === seat ? false : was));
        if (next.exposed === seat) next.exposed = null;
    }
    return taken.drawn;
}

function moveOn(next: Draft, from: number, steps = 1) {
    let turn = from;
    // Seats that have come in are stepped over
    for (let left = steps; left > 0; ) {
        turn = table.seatAfter(turn, next.direction, next.table.hands.length, 1);
        if (!next.finished?.includes(turn)) left--;
    }
    next.turn = turn;
    next.step = "play";
    next.drawn = null;
}

/** Whether places are played for: not where hands change seats and could land on
 *  one that has left. */
const ranks = (rules: HouseRules) => rules.finish === "ranking" && rules.sevenZero !== true;

/** Scores the round for whoever went out, and the match where that ends it. */
function score(next: Draft, out: number, rules: HouseRules) {
    let seat = out;
    // In one round a place is taken by going out; on points, by reaching the target
    if (ranks(rules) && rules.scoring === "round") {
        const finished = [...(next.finished ?? []), out];
        const rest = next.table.hands.map((_, each) => each).filter((each) => !finished.includes(each));
        next.finished = finished;
        if (rest.length > 1) {
            next.stuck = 0;
            if (next.turn === out) moveOn(next, out);
            return;
        }
        next.finished = [...finished, ...rest];
        seat = finished[0]!;
    }
    const won = next.table.hands.reduce(
        (sum, hand) => sum + hand.reduce((total, card) => total + points(card), 0),
        0
    );
    next.points = next.points.map((had, at) => (at === seat ? had + won : had));
    next.roundWinner = seat;
    next.pending = null;
    next.exposed = null;
    next.drawn = null;
    next.step = "scored";
    next.events.push("round");
    if (rules.scoring === "round") next.winner = seat;
    else if (next.points[seat]! >= TARGET_POINTS) {
        if (ranks(rules)) place(next, seat);
        else next.winner = seat;
    }
}

/** Takes the next place on points; the match is over once one seat is left, and
 *  until then the others play on. */
function place(next: Draft, seat: number) {
    const finished = [...(next.finished ?? []), seat];
    const rest = next.table.hands.map((_, each) => each).filter((each) => !finished.includes(each));
    next.finished = rest.length > 1 ? finished : [...finished, ...rest];
    if (rest.length <= 1) next.winner = finished[0]!;
}

/** The seat to play draws what it owes and misses its turn. */
function take(next: Draft, seat: number) {
    give(next, seat, next.pending!.count);
    next.pending = null;
    next.target = seat;
    next.events.push("penalty");
    moveOn(next, seat);
}

function play(
    next: Draft,
    seat: number,
    action: Extract<CardAction, { do: "play" }>,
    rules: HouseRules
): boolean {
    const { card } = action;
    const { color, face } = DECK[card]!;
    if (color === null && action.color === undefined) return false;
    const seats = next.table.hands.length;
    const out = next.table.hands[seat]!.length === 1;
    const swaps = rules.sevenZero === true && face === "7" && !out;
    const rotates = rules.sevenZero === true && face === "0" && !out;
    const { target } = action;
    if (swaps && (target === undefined || target === seat || target >= seats)) return false;
    const jumped = next.turn !== seat;
    const bluff =
        face === "four" && next.table.hands[seat]!.some((each) => DECK[each]!.color === next.color);
    const laid = table.discardCard(next.table, seat, card);
    if (!laid) return false;
    next.table = laid;
    next.color = color ?? action.color!;
    next.events.push(jumped ? "jump" : "play");
    let steps = 1;
    if (face === "reverse") {
        next.direction = next.direction === 1 ? -1 : 1;
        next.events.push("reverse");
        // With two at the table turning round is a skip
        if (seats - (next.finished?.length ?? 0) === 2) steps = 2;
    }
    if (face === "skip") {
        next.events.push("skip");
        let skipped = table.seatAfter(seat, next.direction, seats);
        while (next.finished?.includes(skipped))
            skipped = table.seatAfter(skipped, next.direction, seats);
        next.target = skipped;
        steps = 2;
    }
    if (face === "two" || face === "four") {
        const count = (next.pending?.count ?? 0) + (face === "two" ? 2 : 4);
        next.pending = { count, face, by: seat, bluff };
    }
    if (swaps) {
        next.table = table.swapHands(next.table, seat, target!);
        next.target = target!;
        next.events.push("swap");
    } else if (rotates) {
        next.table = table.rotateHands(next.table, next.direction);
        next.events.push("rotate");
    }
    const left = next.table.hands[seat]!.length;
    // Hands that changed places were never theirs to call
    if (swaps || rotates) next.called = next.called.map(() => false);
    else if (left === 1 && !next.called[seat]) next.exposed = seat;
    else if (left !== 1) next.called = next.called.map((was, at) => (at === seat ? false : was));
    moveOn(next, seat, steps);
    const owed = next.pending;
    if (owed) {
        const due = next.turn;
        const answers =
            !out &&
            ((owed.face === "four" && rules.challenge === true) ||
                next.table.hands[due]!.some((each) => fits(next, due, each, rules)));
        // Nothing to decide, so nobody is made to press for it
        if (!answers) take(next, due);
    }
    if (out) score(next, seat, rules);
    return true;
}

/** The seat to play draws for itself. */
function drawTurn(next: Draft, seat: number, rules: HouseRules) {
    let card: number | undefined;
    let fitting = false;
    do {
        card = give(next, seat, 1)[0];
        fitting = card !== undefined && fits(next, seat, card, rules);
    } while (rules.drawUntil === true && card !== undefined && !fitting);
    next.events.push("draw");
    if (fitting) {
        next.step = "drawn";
        next.drawn = card!;
        next.stuck = 0;
        return;
    }
    next.stuck = card === undefined ? next.stuck + 1 : 0;
    moveOn(next, seat);
    // Nothing left to draw and nobody able to play: the lightest hand goes out
    if (next.stuck >= next.table.hands.length - (next.finished?.length ?? 0)) {
        const weight = next.table.hands.map((hand, at) =>
            next.finished?.includes(at) ? Infinity : hand.reduce((sum, each) => sum + points(each), 0)
        );
        score(next, weight.indexOf(Math.min(...weight)), rules);
    }
}

/** The state after `seat` does `action`, or null where it may not. */
export function act(
    state: ShedState,
    seat: number,
    action: CardAction,
    rules: HouseRules,
    seed?: Seed
): ShedState | null {
    const may = options(state, seat, rules);
    if (action.do === "play" ? !may.playable.includes(action.card) : !may[action.do]) return null;
    if (action.do === "next")
        return {
            ...startRound(state.table.hands.length, state.round, rules, seed ?? freshSeed(), {
                points: state.points,
                round: state.round + 1,
                finished: state.finished
            }),
            ply: state.ply + 1
        };
    const next: Draft = {
        ...state,
        events: [],
        actor: seat,
        target: null,
        ply: state.ply + 1
    };
    if (action.do === "call") {
        if (next.exposed === seat) next.exposed = null;
        next.called = next.called.map((was, at) => (at === seat ? true : was));
        next.events.push("call");
        return next;
    }
    if (action.do === "catch") {
        const caught = next.exposed!;
        give(next, caught, CATCH_PENALTY);
        next.exposed = null;
        next.target = caught;
        next.events.push("catch");
        return next;
    }
    // Any other move closes the window to catch whoever did not call
    next.exposed = null;
    if (action.do === "play") {
        if (!play(next, seat, action, rules)) return null;
        next.stuck = 0;
    } else if (action.do === "draw") drawTurn(next, seat, rules);
    else if (action.do === "pass") {
        next.events.push("pass");
        moveOn(next, seat);
    } else if (action.do === "take") take(next, seat);
    else {
        const owed = next.pending!;
        if (owed.bluff) {
            give(next, owed.by, owed.count);
            next.pending = null;
            next.target = owed.by;
            next.events.push("bluff");
        } else {
            next.pending = { ...owed, count: owed.count + CHALLENGE_PENALTY };
            next.events.push("honest");
            take(next, seat);
        }
    }
    return next;
}

export interface ShedView {
    /** The seats that have come in, first first. */
    readonly finished?: readonly number[];
    /** This seat's cards, and nobody else's. */
    readonly hand: readonly number[];
    readonly counts: readonly number[];
    /** The last cards laid, the top one last. */
    readonly pile: readonly number[];
    readonly drawSize: number;
    readonly color: CardColor;
    readonly direction: table.Direction;
    readonly turn: number;
    readonly step: ShedState["step"];
    readonly pending: { readonly count: number; readonly face: "two" | "four" } | null;
    readonly options: Options;
    readonly exposed: number | null;
    readonly called: readonly boolean[];
    readonly points: readonly number[];
    readonly round: number;
    readonly roundWinner: number | null;
    readonly winner: number | null;
    readonly ply: number;
    readonly events: readonly ShedEvent[];
    readonly actor: number;
    readonly target: number | null;
}

/** What `seat` may see; `null` for a screen that plays no hand. */
export function shedView(state: ShedState, seat: number | null, rules: HouseRules): ShedView {
    const { hand, counts } = table.seenBy(state.table, seat);
    const owed = state.pending;
    return {
        hand: hand.sort((a, b) => a - b),
        counts,
        pile: state.table.discard.slice(-4),
        drawSize: state.table.draw.length,
        color: state.color,
        direction: state.direction,
        turn: state.turn,
        step: state.step,
        // Whether it was a bluff is what a challenge finds out
        pending: owed && { count: owed.count, face: owed.face },
        options: seat === null ? NOTHING : options(state, seat, rules),
        exposed: state.exposed,
        called: state.called,
        points: state.points,
        round: state.round,
        roundWinner: state.roundWinner,
        winner: state.winner,
        finished: state.finished,
        ply: state.ply,
        events: state.events,
        actor: state.actor,
        target: state.target
    };
}
