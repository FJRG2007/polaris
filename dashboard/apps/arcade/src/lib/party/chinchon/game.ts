/**
 * Chinchon: seven cards, draw from the stock or the discards, and close by
 * throwing a card when what is left unmatched is small enough. Points add up
 * deal after deal; who reaches the limit is out, and the last one in wins.
 * Pure: the engine holds the state and only `chinchonView` of it ever leaves.
 */

import * as deck from "../cards/spanish";
import type { HouseRules } from "../rules/options";
import { drawCards, type Table } from "../cards/table";
import { freshSeed, shuffled, type Seed } from "../cards/random";
import { arrange, isChinchon, RUN_HAND, type Arrangement } from "./melds";

/** What closing with every card laid down takes off. */
export const CLEAN_BONUS = 10;

export type ChinchonEvent =
    "deal" | "draw" | "take" | "play" | "reshuffle" | "close" | "clean" | "chinchon" | "out";

export interface Shown extends Arrangement {
    readonly seat: number;
    /** What this deal put on its score. */
    readonly added: number;
}

export interface ChinchonState {
    /** Where places are played for: who came in with a chinchon, who went over
     *  the limit (the first out first), and the final order once it is over. */
    readonly placed?: readonly number[];
    readonly busted?: readonly number[];
    readonly finished?: readonly number[];
    readonly table: Table;
    readonly turn: number;
    readonly starter: number;
    readonly step: "draw" | "discard" | "scored";
    /** The card just taken from the discards: it cannot be thrown straight back. */
    readonly taken: number | null;
    readonly scores: readonly number[];
    readonly out: readonly boolean[];
    readonly closer: number | null;
    /** Every hand laid down, once somebody closes. */
    readonly shown: readonly Shown[] | null;
    readonly deal: number;
    readonly winner: number | null;
    readonly ply: number;
    readonly events: readonly ChinchonEvent[];
    readonly actor: number;
}

export interface ChinchonAction {
    readonly do: string;
    readonly card?: number;
}

/** The first seat still in from `from` on. */
function seatFrom(out: readonly boolean[], from: number): number {
    for (let step = 0; step < out.length; step++) {
        const seat = (from + step) % out.length;
        if (!out[seat]) return seat;
    }
    return from % out.length;
}

export function startDeal(
    seats: number,
    starter: number,
    rules: HouseRules,
    seed: Seed = freshSeed(),
    carried?: Pick<ChinchonState, "scores" | "out" | "deal" | "ply" | "placed" | "busted">
): ChinchonState {
    const out = carried?.out ?? Array.from({ length: seats }, () => false);
    const draw = shuffled(
        deck.spanishDeck({
            eightNine: rules.eightNine === true,
            jokers: rules.jokers === true
        }),
        seed,
        0
    );
    const hands = out.map((gone) => (gone ? [] : draw.splice(-RUN_HAND)));
    const first = seatFrom(out, starter);
    return {
        table: { draw, discard: [draw.pop()!], hands, seed, shuffles: 1 },
        turn: first,
        starter: first,
        step: "draw",
        taken: null,
        scores: carried?.scores ?? out.map(() => 0),
        placed: carried?.placed,
        busted: carried?.busted,
        out,
        closer: null,
        shown: null,
        deal: (carried?.deal ?? 0) + 1,
        winner: null,
        ply: carried?.ply ?? 0,
        events: ["deal"],
        actor: first
    };
}

export interface ChinchonOptions {
    readonly draw: boolean;
    readonly take: boolean;
    /** The cards that may be thrown, and those that close when thrown. */
    readonly discard: readonly number[];
    readonly close: readonly number[];
    readonly next: boolean;
}

const NO_OPTIONS: ChinchonOptions = {
    draw: false,
    take: false,
    discard: [],
    close: [],
    next: false
};

export function chinchonOptions(
    state: ChinchonState,
    seat: number,
    rules: HouseRules
): ChinchonOptions {
    if (state.step === "scored") return { ...NO_OPTIONS, next: state.winner === null };
    if (state.turn !== seat) return NO_OPTIONS;
    const { draw, discard, hands } = state.table;
    if (state.step === "draw")
        return {
            ...NO_OPTIONS,
            draw: draw.length > 0 || discard.length > 1,
            take: discard.length > 0
        };
    const hand = hands[seat]!;
    const throwable = hand.filter((card) => card !== state.taken);
    const limit = Number(rules.close);
    const eightNine = rules.eightNine === true;
    return {
        ...NO_OPTIONS,
        discard: throwable,
        close: throwable.filter(
            (card) =>
                arrange(
                    hand.filter((each) => each !== card),
                    eightNine
                ).points <= limit
        )
    };
}

/** Lays every hand down, adds up and says who is out and whether it is won. */
function showdown(state: ChinchonState, closer: number, rules: HouseRules): ChinchonState {
    const eightNine = rules.eightNine === true;
    const events: ChinchonEvent[] = ["play", "close"];
    const run = rules.chinchonWins === true && isChinchon(state.table.hands[closer]!, eightNine);
    const shown: Shown[] = [];
    const scores = state.scores.map((score, seat) => {
        if (state.out[seat]) return score;
        const laid = arrange(state.table.hands[seat]!, eightNine);
        const clean = seat === closer && !laid.loose.length;
        const added = clean ? -CLEAN_BONUS : laid.points;
        if (clean) events.push("clean");
        shown.push({ ...laid, seat, added });
        return score + added;
    });
    const limit = Number(rules.limit);
    let out = state.out.map((gone, seat) => gone || scores[seat]! >= limit);
    let winner: number | null = null;
    if (rules.finish === "ranking") {
        const placed = [...(state.placed ?? []), ...(run ? [closer] : [])];
        const newly = scores
            .map((_, seat) => seat)
            .filter((seat) => !state.out[seat] && scores[seat]! >= limit && !placed.includes(seat));
        // The higher score went out first, so it places lower
        const busted = [
            ...(state.busted ?? []),
            ...newly.sort((a, b) => scores[b]! - scores[a]!)
        ];
        out = out.map((gone, seat) => gone || placed.includes(seat));
        if (run) events.push("chinchon");
        const left = out.flatMap((gone, seat) => (gone ? [] : [seat]));
        const done = left.length <= 1;
        const finished = done ? [...placed, ...left, ...[...busted].reverse()] : undefined;
        if (done) winner = finished![0]!;
        if (out.some((gone, seat) => gone && !state.out[seat])) events.push("out");
        const step = "scored" as const;
        return { ...state, scores, out, shown, closer, winner, step, events, placed, busted, finished };
    }
    if (run) {
        winner = closer;
        events.push("chinchon");
    } else {
        const left = out.flatMap((gone, seat) => (gone ? [] : [seat]));
        if (left.length === 1) winner = left[0]!;
        // Everyone went over at once: the lowest score of them takes it
        if (!left.length) {
            winner = shown
                .map((each) => each.seat)
                .reduce((low, seat) => (scores[seat]! < scores[low]! ? seat : low));
            out = out.map((gone, seat) => gone && seat !== winner);
        }
    }
    if (out.some((gone, seat) => gone && !state.out[seat])) events.push("out");
    return { ...state, scores, out, shown, closer, winner, step: "scored", events };
}

export function actChinchon(
    state: ChinchonState,
    seat: number,
    action: ChinchonAction,
    rules: HouseRules,
    seed?: Seed
): ChinchonState | null {
    const may = chinchonOptions(state, seat, rules);
    const base = { ...state, ply: state.ply + 1, actor: seat };
    const { table } = state;
    if (action.do === "next") {
        if (!may.next) return null;
        const seats = state.out.length;
        return startDeal(seats, state.starter + 1, rules, seed ?? freshSeed(), base);
    }
    if (action.do === "draw") {
        if (!may.draw) return null;
        const drawn = drawCards(table, seat, 1);
        return {
            ...base,
            table: drawn.table,
            step: "discard",
            taken: null,
            events: drawn.reshuffled ? ["reshuffle", "draw"] : ["draw"]
        };
    }
    if (action.do === "take") {
        if (!may.take) return null;
        const card = table.discard.at(-1)!;
        return {
            ...base,
            table: {
                ...table,
                discard: table.discard.slice(0, -1),
                hands: table.hands.map((hand, at) => (at === seat ? [...hand, card] : hand))
            },
            step: "discard",
            taken: card,
            events: ["take"]
        };
    }
    const card = action.card;
    const allowed = action.do === "play" ? may.discard : action.do === "close" ? may.close : null;
    if (card === undefined || !allowed?.includes(card)) return null;
    const thrown: ChinchonState = {
        ...base,
        table: {
            ...table,
            discard: [...table.discard, card],
            hands: table.hands.map((hand, at) =>
                at === seat ? hand.filter((each) => each !== card) : hand
            )
        },
        taken: null,
        events: ["play"]
    };
    if (action.do === "close") return showdown(thrown, seat, rules);
    return { ...thrown, step: "draw", turn: seatFrom(state.out, seat + 1) };
}

/** What a seat may know: its own cards, the top discard and everyone's count;
 *  every hand once they are laid down. */
export function chinchonView(state: ChinchonState, viewer: number | null, rules: HouseRules) {
    const { table, ...open } = state;
    return {
        ...open,
        drawSize: table.draw.length,
        top: table.discard.at(-1) ?? null,
        hand: viewer === null ? [] : [...(table.hands[viewer] ?? [])],
        counts: table.hands.map((hand) => hand.length),
        options: viewer === null ? NO_OPTIONS : chinchonOptions(state, viewer, rules)
    };
}

export type ChinchonView = ReturnType<typeof chinchonView>;
