/**
 * The house rules of every party game, in one place: the schema both sides check
 * them against, the standard ones, and how a saved set is read back.
 */

import { z } from "zod";
import * as sea from "./rules/sea";
import * as grid from "./rules/grid";
import type { PartyKind } from "./schema";
import { RACES } from "./race/rules";
import { MINES_OPTIONS } from "./mines/rules";
import { WORD_OPTIONS } from "./word/rules";
import { REACTION_OPTIONS } from "./reaction/rules";
import { BINGO_OPTIONS } from "./bingo/rules";
import { DOMINOES_OPTIONS } from "./dominoes/rules";
import { POOL_OPTIONS } from "./pool/rules";
import { MEMORY_OPTIONS } from "./memory/rules";
import { CHESS_OPTIONS } from "./chess/options";
import { DRAW_OPTIONS } from "./draw/options";
import { SHED_OPTIONS } from "./shed/options";
import { BRISCA_OPTIONS } from "./brisca/options";
import { CHINCHON_OPTIONS } from "./chinchon/options";
import { DOTS_OPTIONS } from "./boards/dots";
import { QUIZ_OPTIONS } from "./rules/quiz";
import { TRIVIA_OPTIONS } from "./trivia/options";
import { GOMOKU_OPTIONS } from "./boards/gomoku";
import { MANCALA_OPTIONS } from "./boards/mancala";
import { REVERSI_OPTIONS } from "./boards/reversi";
import { CHECKERS_OPTIONS } from "./boards/checkers";
import { choice, offered, type HouseRules, type RuleOption, type RuleOptions } from "./rules/options";

/** The games whose turns a timer can run out on. Chess keeps to its own clock. */
const TIMED: ReadonlySet<string> = new Set([
    "three",
    "four",
    "sea",
    "gomoku",
    "reversi",
    "checkers",
    "dots",
    "mancala",
    "parchis",
    "goose",
    "shed",
    "brisca",
    "chinchon",
    "dominoes",
    "pool",
    "memory",
    "mines",
    "word",
    "reaction"
]);

/** The games that go by turns in one mode alone: the timer is offered there. */
const TURN_MODE: Partial<Record<PartyKind, string>> = {
    memory: "turns",
    mines: "battle",
    word: "coop",
    reaction: "turns"
};

/** The games that may be played on after a winner, for the other places. */
const RANKED: ReadonlySet<string> = new Set(["parchis", "goose", "shed", "chinchon"]);

/** Seconds a turn may take. A function, as the engine and the rules import each
 *  other. */
function turnTimer(kind: PartyKind): RuleOption {
    const mode = TURN_MODE[kind];
    const option = choice("off", "15", "30", "60");
    return mode ? { ...option, when: ["mode", mode] } : option;
}

/** Read at the call, never at load: the engine and the schema import each other. */
export function gameOptions(kind: PartyKind): RuleOptions {
    const all: Record<PartyKind, RuleOptions> = {
        quiz: QUIZ_OPTIONS,
        trivia: TRIVIA_OPTIONS,
        three: grid.THREE_OPTIONS,
        four: grid.FOUR_OPTIONS,
        sea: sea.SEA_OPTIONS,
        gomoku: GOMOKU_OPTIONS,
        reversi: REVERSI_OPTIONS,
        checkers: CHECKERS_OPTIONS,
        dots: DOTS_OPTIONS,
        mancala: MANCALA_OPTIONS,
        parchis: RACES.parchis.options,
        goose: RACES.goose.options,
        chess: CHESS_OPTIONS,
        shed: SHED_OPTIONS,
        brisca: BRISCA_OPTIONS,
        chinchon: CHINCHON_OPTIONS,
        memory: MEMORY_OPTIONS,
        mines: MINES_OPTIONS,
        word: WORD_OPTIONS,
        reaction: REACTION_OPTIONS,
        draw: DRAW_OPTIONS,
        bingo: BINGO_OPTIONS,
        dominoes: DOMINOES_OPTIONS,
        pool: POOL_OPTIONS
    };
    return {
        ...all[kind],
        ...(RANKED.has(kind) ? { finish: choice("first", "ranking") } : {}),
        ...(TIMED.has(kind) ? { turnTimer: turnTimer(kind) } : {})
    };
}

function valueSchema(option: RuleOption): z.ZodTypeAny {
    if (option.type === "boolean") return z.boolean();
    if (option.type === "number") return z.number().int().min(option.min).max(option.max);
    if (option.accepts) return z.string().refine(option.accepts);
    return z.enum(option.values as [string, ...string[]]);
}

/** A set of rules as sent: nothing that is not offered, and every one left out
 *  is the standard one. */
export function parseOptions(options: RuleOptions, input: unknown): HouseRules | null {
    const shape = Object.fromEntries(
        Object.entries(options).map(([key, option]) => [
            key,
            valueSchema(option).default(option.default)
        ])
    );
    const parsed = z.object(shape).strict().safeParse(input);
    return parsed.success ? (parsed.data as HouseRules) : null;
}

/** The whole set of a game's rules, or null where any of it is not allowed. */
export function parseRules(kind: PartyKind, input: unknown): HouseRules | null {
    return parseOptions(gameOptions(kind), input);
}

export const defaultRules = (kind: PartyKind): HouseRules => parseRules(kind, {})!;

/** A saved set, keeping what this version still offers: one written by another
 *  version never breaks the screen. */
export function sanitizeRules(kind: PartyKind, stored: unknown): HouseRules {
    const source = (typeof stored === "object" && stored !== null ? stored : {}) as Record<
        string,
        unknown
    >;
    const kept = Object.entries(gameOptions(kind)).filter(
        ([key, option]) => valueSchema(option).safeParse(source[key]).success
    );
    return parseRules(kind, Object.fromEntries(kept.map(([key]) => [key, source[key]])))!;
}

/** The options that are not at their standard, in the order they are listed. */
export function changedRules(kind: PartyKind, rules: HouseRules): string[] {
    return Object.entries(gameOptions(kind))
        .filter(([key, option]) => {
            if (!offered(option, rules)) return false;
            return rules[key] !== undefined && rules[key] !== option.default;
        })
        .map(([key]) => key);
}
