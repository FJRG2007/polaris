/**
 * Five dice and a score sheet: up to three throws a turn, keeping any dice,
 * then one box of the sheet is filled. Two ways of scoring: the classic sheet,
 * and the generala one with its bonus for dice served on the first throw.
 * Nothing is hidden, so the state is what every seat sees.
 */

import { rollDice } from "../rules/dice";
import { bounded, choice, toggle, type HouseRules, type RuleOptions } from "../rules/options";

export const DICE = 5;
export const THROWS = 3;

const generalaOnly = ["scoring", "generala"] as const;
const classicOnly = ["scoring", "classic"] as const;

export const SHEET_OPTIONS: RuleOptions = {
    players: bounded(1, 6, 2),
    scoring: choice("classic", "generala"),
    upperBonus: { ...toggle(true), when: classicOnly },
    served: { ...toggle(true), when: generalaOnly },
    double: { ...toggle(true), when: generalaOnly }
};

const UPPER = ["ones", "twos", "threes", "fours", "fives", "sixes"] as const;
const CLASSIC = [
    ...UPPER,
    "threeKind",
    "fourKind",
    "fullHouse",
    "smallStraight",
    "largeStraight",
    "five",
    "chance"
] as const;
const GENERALA = [...UPPER, "straight", "full", "poker", "generala", "double"] as const;

export type Category = (typeof CLASSIC)[number] | (typeof GENERALA)[number];

/** The boxes of the sheet, in the order they are listed and addressed by. */
export function categories(rules: HouseRules): readonly Category[] {
    if (rules.scoring !== "generala") return CLASSIC;
    return rules.double === false ? GENERALA.slice(0, -1) : GENERALA;
}

export const UPPER_TARGET = 63;
export const UPPER_BONUS = 35;
export const SERVED_BONUS = 5;

const countsOf = (dice: readonly number[]) => {
    const counts = [0, 0, 0, 0, 0, 0, 0];
    for (const die of dice) counts[die]! += 1;
    return counts;
};

const sum = (dice: readonly number[]) => dice.reduce((total, die) => total + die, 0);

/** The longest run of faces in a row. */
function run(counts: readonly number[]): number {
    let best = 0;
    let held = 0;
    for (let face = 1; face <= 6; face++) {
        held = counts[face]! ? held + 1 : 0;
        best = Math.max(best, held);
    }
    return best;
}

/**
 * What `dice` are worth in `category`. `served` is a first throw, and
 * `generala` what the generala box already holds.
 */
export function pointsFor(
    category: Category,
    dice: readonly number[],
    rules: HouseRules,
    served: boolean,
    generala: number | null = null
): number {
    const counts = countsOf(dice);
    const most = Math.max(...counts);
    const face = UPPER.indexOf(category as (typeof UPPER)[number]) + 1;
    if (face) return counts[face]! * face;
    const bonus = served && rules.served !== false ? SERVED_BONUS : 0;
    const full = counts.includes(3) && counts.includes(2);
    // In generala a one also closes the run after a six: 3-4-5-6-1
    const straight = run(counts) === 5 || (most === 1 && counts[2] === 0);
    switch (category) {
        case "threeKind":
            return most >= 3 ? sum(dice) : 0;
        case "fourKind":
            return most >= 4 ? sum(dice) : 0;
        case "fullHouse":
            return full ? 25 : 0;
        case "smallStraight":
            return run(counts) >= 4 ? 30 : 0;
        case "largeStraight":
            return run(counts) === 5 ? 40 : 0;
        case "five":
            return most === 5 ? 50 : 0;
        case "chance":
            return sum(dice);
        case "straight":
            return straight ? 20 + bonus : 0;
        case "full":
            return full ? 30 + bonus : 0;
        case "poker":
            return most >= 4 ? 40 + bonus : 0;
        case "generala":
            return most === 5 ? 50 + bonus : 0;
        default:
            // A second generala counts only after a first one was scored
            return most === 5 && (generala ?? 0) > 0 ? 100 + bonus : 0;
    }
}

export type Sheet = readonly (number | null)[];

export function upperSum(sheet: Sheet): number {
    return sheet.slice(0, UPPER.length).reduce<number>((total, each) => total + (each ?? 0), 0);
}

export const bonusOf = (sheet: Sheet, rules: HouseRules): number =>
    rules.scoring !== "generala" && rules.upperBonus !== false && upperSum(sheet) >= UPPER_TARGET
        ? UPPER_BONUS
        : 0;

export const totalOf = (sheet: Sheet, rules: HouseRules): number =>
    sheet.reduce<number>((total, each) => total + (each ?? 0), 0) + bonusOf(sheet, rules);

export interface SheetState {
    readonly sheets: readonly Sheet[];
    readonly turn: number;
    /** Empty before the turn's first throw. */
    readonly dice: readonly number[];
    /** Which dice the last throw kept, one bit a die. */
    readonly held: number;
    readonly throws: number;
    /** Counts every throw and box filled. */
    readonly ply: number;
    readonly last: {
        readonly seat: number;
        readonly category: Category;
        readonly points: number;
    } | null;
    readonly winners: readonly number[] | null;
}

export function startSheet(rules: HouseRules, players: number, starter: number): SheetState {
    const size = categories(rules).length;
    return {
        sheets: Array.from({ length: players }, () => new Array<number | null>(size).fill(null)),
        turn: starter % players,
        dice: [],
        held: 0,
        throws: 0,
        ply: 0,
        last: null,
        winners: null
    };
}

export interface SheetAction {
    readonly do: "roll" | "score";
    readonly hold?: number;
    readonly category?: number;
}

/** What the dice in hand would put in each box of `seat`; null where filled. */
export function preview(state: SheetState, seat: number, rules: HouseRules): (number | null)[] {
    const boxes = categories(rules);
    const sheet = state.sheets[seat]!;
    const generala = sheet[boxes.indexOf("generala")] ?? null;
    return boxes.map((category, index) =>
        sheet[index] !== null || !state.dice.length
            ? null
            : pointsFor(category, state.dice, rules, state.throws === 1, generala)
    );
}

/** The state after `seat` throws or fills a box, or null where it may not. */
export function sheetAct(
    state: SheetState,
    seat: number,
    action: SheetAction,
    rules: HouseRules,
    random: () => number
): SheetState | null {
    if (state.winners !== null || seat !== state.turn) return null;
    if (action.do === "roll") {
        if (state.throws >= THROWS) return null;
        const held = state.throws ? (action.hold ?? 0) : 0;
        // Keeping all five is no throw at all
        if (held === (1 << DICE) - 1) return null;
        const fresh = rollDice(DICE, random);
        const dice = fresh.map((die, index) => (held & (1 << index) ? state.dice[index]! : die));
        return { ...state, dice, held, throws: state.throws + 1, ply: state.ply + 1 };
    }
    const index = action.category;
    if (index === undefined || !state.throws) return null;
    const points = preview(state, seat, rules)[index];
    if (points === null || points === undefined) return null;
    const sheets = state.sheets.map((sheet, each) =>
        each === seat ? sheet.map((box, at) => (at === index ? points : box)) : sheet
    );
    const done = sheets.every((sheet) => sheet.every((box) => box !== null));
    const totals = sheets.map((sheet) => totalOf(sheet, rules));
    const best = Math.max(...totals);
    return {
        sheets,
        turn: done ? seat : (seat + 1) % sheets.length,
        dice: done ? state.dice : [],
        held: 0,
        throws: 0,
        ply: state.ply + 1,
        last: { seat, category: categories(rules)[index]!, points },
        winners: done ? totals.flatMap((total, each) => (total === best ? [each] : [])) : null
    };
}

/** What a box usually brings, so the computer does not spend it on less. */
const PAR: Readonly<Partial<Record<Category, number>>> = {
    threeKind: 18,
    fourKind: 10,
    fullHouse: 14,
    smallStraight: 22,
    largeStraight: 18,
    five: 8,
    chance: 20,
    straight: 7,
    full: 9,
    poker: 8,
    generala: 4,
    double: 1
};

/** The best box for `dice` and how good filling it is. */
function bestBox(
    dice: readonly number[],
    sheet: Sheet,
    rules: HouseRules,
    served: boolean
): { index: number; value: number } {
    const boxes = categories(rules);
    const generala = sheet[boxes.indexOf("generala")] ?? null;
    const bonus = rules.scoring !== "generala" && rules.upperBonus !== false;
    let best = { index: -1, value: -Infinity };
    boxes.forEach((category, index) => {
        if (sheet[index] !== null) return;
        const points = pointsFor(category, dice, rules, served, generala);
        const face = index < UPPER.length ? index + 1 : 0;
        // Three of a face is the pace the upper bonus asks for
        const value = face
            ? points - face * 2.5 + (bonus ? (points - face * 3) * 1.2 : 0)
            : points - (PAR[category] ?? 0);
        if (value > best.value) best = { index, value };
    });
    return best;
}

type Fall = { readonly dice: readonly number[]; weight: number };

/** Every way `count` dice may fall, each with how often it does. */
const falls: Fall[][] = [];
function fallsOf(count: number): Fall[] {
    const known = falls[count];
    if (known) return known;
    const seen = new Map<string, Fall>();
    const walk = (dice: number[]) => {
        if (dice.length === count) {
            const sorted = [...dice].sort((a, b) => a - b);
            const key = sorted.join("");
            const held = seen.get(key);
            if (held) held.weight += 1;
            else seen.set(key, { dice: sorted, weight: 1 });
            return;
        }
        for (let face = 1; face <= 6; face++) walk([...dice, face]);
    };
    walk([]);
    return (falls[count] = [...seen.values()]);
}

/** The dice to keep that promise the most on the next throw, and that promise. */
export function bestHold(
    dice: readonly number[],
    sheet: Sheet,
    rules: HouseRules
): { hold: number; value: number } {
    const tried = new Map<string, number>();
    let best = { hold: 0, value: -Infinity };
    for (let hold = 0; hold < (1 << DICE) - 1; hold++) {
        const kept = dice.filter((_, index) => hold & (1 << index));
        const key = [...kept].sort((a, b) => a - b).join("");
        let value = tried.get(key);
        if (value === undefined) {
            let total = 0;
            let weights = 0;
            for (const fall of fallsOf(DICE - kept.length)) {
                total += bestBox([...kept, ...fall.dice], sheet, rules, false).value * fall.weight;
                weights += fall.weight;
            }
            value = total / weights;
            tried.set(key, value);
        }
        if (value > best.value) best = { hold, value };
    }
    return best;
}

/** The computer's throw or box. Easy keeps whatever face it has most of. */
export function sheetBot(
    state: SheetState,
    seat: number,
    level: "easy" | "hard",
    rules: HouseRules,
    random: () => number = Math.random
): SheetAction | null {
    if (state.winners !== null || state.turn !== seat) return null;
    if (!state.throws) return { do: "roll", hold: 0 };
    const sheet = state.sheets[seat]!;
    const now = bestBox(state.dice, sheet, rules, state.throws === 1);
    if (state.throws < THROWS) {
        if (level === "hard") {
            const next = bestHold(state.dice, sheet, rules);
            if (next.value > now.value) return { do: "roll", hold: next.hold };
        } else {
            const counts = countsOf(state.dice);
            const face = counts.lastIndexOf(Math.max(...counts));
            const hold = state.dice.reduce(
                (mask, die, index) => (die === face ? mask | (1 << index) : mask),
                0
            );
            if (counts[face]! < 4 && random() < 0.85) return { do: "roll", hold };
        }
    }
    if (level === "easy" && random() < 0.8) {
        const points = preview(state, seat, rules);
        const most = Math.max(...points.map((each) => each ?? -1));
        return { do: "score", category: points.indexOf(most) };
    }
    return { do: "score", category: now.index };
}
