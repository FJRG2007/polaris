/**
 * Bingo, 90 balls (3x9 cards) or 75 (5x5 with a free center). Pure state and
 * rules: the order of the balls stays with whoever runs the match, a claim is
 * checked against the balls drawn (never against what a screen marked), and a
 * ball is drawn each time `due` passes.
 */

import { seeded, type Random } from "../puzzle/seeded";
import { freshSeed, shuffled, type Seed } from "../cards/random";
import { bounded, choice, toggle, type HouseRules, type RuleOptions } from "../rules/options";

export const MAX_BINGO_PLAYERS = 16;
export const MAX_CARDS = 4;
/** Balls a false claim keeps its player from claiming, where that is played. */
export const PENALTY_BALLS = 3;
/** After the last ball, this long to claim before the card that has it wins. */
export const LAST_CALL_MS = 30_000;

export const BINGO_OPTIONS: RuleOptions = {
    variant: choice("90", "75"),
    twoLines: { ...toggle(true), when: ["variant", "90"] },
    pattern: { ...choice("line", "corners", "cross", "frame", "full"), when: ["variant", "75"] },
    pace: choice("normal", "slow", "fast"),
    autoMark: toggle(false),
    penalty: toggle(false),
    // The seats of one device, and of a game against the computer
    players: bounded(2, 6, 3)
};

const PACE_MS: Readonly<Record<string, number>> = { slow: 9000, normal: 6000, fast: 3500 };
export const paceMs = (rules: HouseRules): number => PACE_MS[String(rules.pace)] ?? 6000;

export type Variant = "90" | "75";
export type Prize = "line" | "two" | "house" | "pattern";
export type BingoEvent = "ball" | "line" | "two" | "house" | "pattern" | "false";
/** A card row by row; 0 is a blank, or the free center of a 5x5 one. */
export type Card = readonly number[];

export const columnsOf = (variant: Variant): number => (variant === "90" ? 9 : 5);
export const highestOf = (variant: Variant): number => (variant === "90" ? 90 : 75);

const pick = (from: number, to: number, count: number, random: Random): number[] => {
    const pool = Array.from({ length: to - from + 1 }, (_, index) => from + index);
    const out: number[] = [];
    while (out.length < count) out.push(...pool.splice(Math.floor(random() * pool.length), 1));
    return out.sort((a, b) => a - b);
};

/** Three rows of five numbers each, every column holding one to three. */
function card90(random: Random): number[] {
    const counts = Array<number>(9).fill(1);
    for (let extra = 6; extra > 0; ) {
        const column = Math.floor(random() * 9);
        if (counts[column]! === 3) continue;
        counts[column]!++;
        extra--;
    }
    const room = [5, 5, 5];
    const cells = Array<number>(27).fill(0);
    // Fullest columns first, each into the rows with most room, so it always fits
    const order = counts
        .map((count, column) => ({ count, column, tie: random() }))
        .sort((a, b) => b.count - a.count || a.tie - b.tie);
    for (const { count, column } of order) {
        const rows = [0, 1, 2]
            .map((row) => ({ row, tie: random() }))
            .sort((a, b) => room[b.row]! - room[a.row]! || a.tie - b.tie)
            .slice(0, count)
            .map((each) => each.row)
            .sort();
        const from = column === 0 ? 1 : column * 10;
        const to = column === 8 ? 90 : column * 10 + 9;
        const numbers = pick(from, to, count, random);
        rows.forEach((row, index) => {
            cells[row * 9 + column] = numbers[index]!;
            room[row]!--;
        });
    }
    return cells;
}

/** Five of fifteen numbers a column, the center free. */
function card75(random: Random): number[] {
    const columns = [0, 1, 2, 3, 4].map((column) =>
        pick(column * 15 + 1, column * 15 + 15, 5, random)
    );
    return Array.from({ length: 25 }, (_, cell) =>
        cell === 12 ? 0 : columns[cell % 5]![Math.floor(cell / 5)]!
    );
}

export function makeCard(variant: Variant, random: Random): number[] {
    return variant === "90" ? card90(random) : card75(random);
}

export interface PrizeWon {
    readonly prize: Prize;
    /** -1 once its winner left the table. */
    readonly seat: number;
    /** How many balls were out. */
    readonly at: number;
}

export interface BingoState {
    readonly variant: Variant;
    /** Every ball in the order it comes out: never part of a view. */
    readonly order: readonly number[];
    readonly count: number;
    /** `pick`: cards may be changed, and no ball is out yet. */
    readonly step: "pick" | "calling" | "done";
    readonly cards: readonly (readonly Card[])[];
    /** The numbers each seat marked by hand, which proves nothing. */
    readonly marks: readonly (readonly number[])[];
    readonly prizes: readonly PrizeWon[];
    /** The ball count up to which each seat may not claim. */
    readonly frozen: readonly number[];
    /** When the next ball comes out; null while nothing is due. */
    readonly due: number | null;
    readonly paused: boolean;
    readonly winners: readonly number[] | null;
    /** Whose claim was last found false. */
    readonly falseSeat: number | null;
    readonly last: { readonly seq: number; readonly event: BingoEvent } | null;
}

const dealt = (variant: Variant, count: number): Card[] => {
    const random = seeded(freshSeed().join("-"));
    return Array.from({ length: count }, () => makeCard(variant, random));
};

export function startBingo(
    rules: HouseRules,
    seats: number,
    /** How many cards each seat holds, kept from the round before. */
    held: readonly number[] = [],
    seed: Seed = freshSeed()
): BingoState {
    const variant: Variant = rules.variant === "75" ? "75" : "90";
    const balls = Array.from({ length: highestOf(variant) }, (_, index) => index + 1);
    return {
        variant,
        order: shuffled(balls, seed, 0),
        count: 0,
        step: "pick",
        cards: Array.from({ length: seats }, (_, seat) => dealt(variant, held[seat] ?? 1)),
        marks: Array.from({ length: seats }, () => []),
        prizes: [],
        frozen: Array<number>(seats).fill(0),
        due: null,
        paused: false,
        winners: null,
        falseSeat: null,
        last: null
    };
}

/** The prize now being played for, or null once all are taken. */
export function nextPrize(
    state: Pick<BingoState, "variant" | "prizes">,
    rules: HouseRules
): Prize | null {
    const order: Prize[] =
        state.variant === "75"
            ? ["pattern"]
            : rules.twoLines === false
              ? ["line", "house"]
              : ["line", "two", "house"];
    return order.find((prize) => !state.prizes.some((won) => won.prize === prize)) ?? null;
}

const FIVE = [0, 1, 2, 3, 4];

/** The cells of a 5x5 card a pattern is made of: any one group wins. */
function patternCells(pattern: string): number[][] {
    const rows = FIVE.map((row) => FIVE.map((col) => row * 5 + col));
    const columns = FIVE.map((col) => FIVE.map((row) => row * 5 + col));
    const falling = FIVE.map((at) => at * 6);
    const rising = FIVE.map((at) => (at + 1) * 4);
    const all = rows.flat();
    if (pattern === "corners") return [[0, 4, 20, 24]];
    if (pattern === "cross") return [[...falling, ...rising]];
    if (pattern === "frame")
        return [all.filter((cell) => cell < 5 || cell >= 20 || cell % 5 === 0 || cell % 5 === 4)];
    if (pattern === "full") return [all];
    return [...rows, ...columns, falling, rising];
}

/** Whether the balls drawn give this card that prize. */
export function hasPrize(
    card: Card,
    drawn: ReadonlySet<number>,
    prize: Prize,
    rules: HouseRules
): boolean {
    if (prize === "pattern")
        return patternCells(String(rules.pattern)).some((cells) =>
            cells.every((cell) => card[cell] === 0 || drawn.has(card[cell]!))
        );
    const lines = [0, 9, 18].filter((start) =>
        card.slice(start, start + 9).every((number) => !number || drawn.has(number))
    ).length;
    return lines >= (prize === "line" ? 1 : prize === "two" ? 2 : 3);
}

export const drawnOf = (state: Pick<BingoState, "order" | "count">): ReadonlySet<number> =>
    new Set(state.order.slice(0, state.count));

const said = (state: BingoState, event: BingoEvent) => ({
    seq: (state.last?.seq ?? 0) + 1,
    event
});

export type BingoAction =
    | { readonly do: "cards"; readonly count?: number }
    | { readonly do: "begin" | "pause" | "resume" }
    | { readonly do: "claim"; readonly card?: number }
    | { readonly do: "mark"; readonly number?: number };

const replaced = <T>(list: readonly T[], at: number, value: T): T[] =>
    list.map((each, index) => (index === at ? value : each));

/** A claim of the prize being played for, checked against the balls drawn. */
function claim(state: BingoState, seat: number, at: number, rules: HouseRules): BingoState | null {
    const prize = nextPrize(state, rules);
    const card = state.cards[seat]?.[at];
    if (state.step !== "calling" || !prize || !card || state.count < state.frozen[seat]!)
        return null;
    if (!hasPrize(card, drawnOf(state), prize, rules))
        return {
            ...state,
            frozen:
                rules.penalty === true
                    ? replaced(state.frozen, seat, state.count + PENALTY_BALLS)
                    : state.frozen,
            falseSeat: seat,
            last: said(state, "false")
        };
    const prizes = [...state.prizes, { prize, seat, at: state.count }];
    const over = nextPrize({ variant: state.variant, prizes }, rules) === null;
    return {
        ...state,
        prizes,
        falseSeat: null,
        last: said(state, prize),
        ...(over ? { step: "done" as const, winners: [seat], due: null } : {})
    };
}

/** What `seat` does, or whoever runs the game (`host`); null where the rules
 *  refuse it. */
export function actBingo(
    state: BingoState,
    seat: number | null,
    host: boolean,
    action: BingoAction,
    rules: HouseRules,
    now: number
): BingoState | null {
    if (state.step === "done") return null;
    switch (action.do) {
        case "begin":
            if (!host || state.step !== "pick") return null;
            return { ...state, step: "calling", due: now + 1500 };
        case "pause":
        case "resume": {
            const paused = action.do === "pause";
            if (!host || state.step !== "calling" || state.paused === paused) return null;
            return { ...state, paused, due: paused ? null : now + paceMs(rules) };
        }
        case "cards": {
            if (seat === null || state.step !== "pick" || !state.cards[seat]) return null;
            const count = action.count ?? state.cards[seat]!.length;
            if (count < 1 || count > MAX_CARDS) return null;
            return { ...state, cards: replaced(state.cards, seat, dealt(state.variant, count)) };
        }
        case "claim":
            return seat === null ? null : claim(state, seat, action.card ?? 0, rules);
        case "mark": {
            const { number } = action;
            if (seat === null || state.step !== "calling" || !number) return null;
            if (!state.cards[seat]?.some((card) => card.includes(number))) return null;
            const marks = state.marks[seat]!;
            const next = marks.includes(number)
                ? marks.filter((each) => each !== number)
                : [...marks, number];
            return { ...state, marks: replaced(state.marks, seat, next) };
        }
    }
}

/** The first seat and card that hold the prize being played for. */
function holder(state: BingoState, rules: HouseRules): { seat: number; card: number } | null {
    const prize = nextPrize(state, rules);
    if (!prize) return null;
    const drawn = drawnOf(state);
    for (const [seat, cards] of state.cards.entries()) {
        const card = cards.findIndex((each) => hasPrize(each, drawn, prize, rules));
        if (card >= 0) return { seat, card };
    }
    return null;
}

/** The next ball, or, once the last call ran out, the prizes to who holds them. */
export function expireBingo(state: BingoState, rules: HouseRules, now: number): BingoState | null {
    if (state.step !== "calling" || state.due === null || now < state.due) return null;
    if (state.count < state.order.length) {
        const count = state.count + 1;
        const wait = count === state.order.length ? LAST_CALL_MS : paceMs(rules);
        return { ...state, count, due: now + wait, last: said(state, "ball") };
    }
    // Every ball is out, so every prize is on some card
    const found = holder(state, rules)!;
    const thawed = { ...state, frozen: state.frozen.map(() => 0) };
    const next = claim(thawed, found.seat, found.card, rules)!;
    return next.step === "done" ? next : { ...next, due: now + paceMs(rules) };
}

/** The card a computer would claim with right now, or null. */
export function bingoBot(state: BingoState, seat: number, rules: HouseRules): number | null {
    const prize = nextPrize(state, rules);
    if (state.step !== "calling" || !prize || state.count < state.frozen[seat]!) return null;
    const drawn = drawnOf(state);
    const at = state.cards[seat]!.findIndex((card) => hasPrize(card, drawn, prize, rules));
    return at < 0 ? null : at;
}

/** A seat leaves and the game goes on without its cards. */
export function dropSeat(state: BingoState, seat: number): BingoState {
    const without = <T>(list: readonly T[]) => list.filter((_, index) => index !== seat);
    return {
        ...state,
        cards: without(state.cards),
        marks: without(state.marks),
        frozen: without(state.frozen),
        prizes: state.prizes.map((won) => ({
            ...won,
            seat: won.seat === seat ? -1 : won.seat > seat ? won.seat - 1 : won.seat
        })),
        falseSeat: null
    };
}

/** Everyone sees every card, as in a hall; only the balls to come are hidden. */
export interface BingoView extends Omit<BingoState, "order" | "due"> {
    readonly drawn: readonly number[];
    readonly prize: Prize | null;
}

export function bingoView(state: BingoState, rules: HouseRules): BingoView {
    const { order, due: _due, ...shown } = state;
    return { ...shown, drawn: order.slice(0, state.count), prize: nextPrize(state, rules) };
}
