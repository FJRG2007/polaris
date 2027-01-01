/**
 * Five keys: find the five-letter word in six tries. Alone, racing on one word
 * with a board each, or taking turns on one shared board. A daily word is the
 * same for everybody on a calendar day; practice is dealt from a fresh seed.
 * The state is the server's: `wordView` is all a seat is ever sent, and it
 * holds neither the word nor another racer's letters before the game ends.
 */

import enList from "./words/en.json";
import esList from "./words/es.json";
import { dayOf, pickOne, seeded, shuffled, type Random } from "../puzzle/seeded";
import { bounded, choice, toggle, type HouseRules, type RuleOptions } from "../rules/options";

export const LENGTH = 5;
export const TRIES = 6;
/** Solved in this many tries or fewer is worth an achievement. */
export const SHARP_TRIES = 2;

export type Lang = "en" | "es";
export const WORDS: Readonly<Record<Lang, readonly string[]>> = {
    en: enList.words.split(" "),
    es: esList.words.split(" ")
};

export const KEYBOARDS: Readonly<Record<Lang, readonly string[]>> = {
    en: ["qwertyuiop", "asdfghjkl", "zxcvbnm"],
    es: ["qwertyuiop", "asdfghjklñ", "zxcvbnm"]
};

export const WORD_OPTIONS: RuleOptions = {
    players: bounded(1, 4, 2),
    mode: choice("race", "coop"),
    language: choice("auto", "en", "es"),
    daily: toggle(true),
    hard: toggle(false),
    listed: toggle(false)
};

export const languageOf = (rules: HouseRules, locale?: string): Lang =>
    rules.language === "en" || rules.language === "es"
        ? rules.language
        : locale?.toLowerCase().startsWith("es")
          ? "es"
          : "en";

/** 0 absent, 1 in the word at another place, 2 in its place. */
export type Score = 0 | 1 | 2;

/** A repeated letter is marked no more times than the word holds it. */
export function scoreGuess(answer: string, guess: string): Score[] {
    const scores: Score[] = Array.from({ length: LENGTH }, () => 0);
    const left = new Map<string, number>();
    for (let at = 0; at < LENGTH; at++)
        if (guess[at] === answer[at]) scores[at] = 2;
        else left.set(answer[at]!, (left.get(answer[at]!) ?? 0) + 1);
    for (let at = 0; at < LENGTH; at++) {
        const held = left.get(guess[at]!) ?? 0;
        if (scores[at] === 2 || !held) continue;
        scores[at] = 1;
        left.set(guess[at]!, held - 1);
    }
    return scores;
}

export type Refusal = "short" | "unlisted" | "hard" | "repeated";

/** Why a guess may not be made, or null. Shared with the screen, so it can say. */
export function refusal(
    lang: Lang,
    guesses: readonly string[],
    scores: readonly (readonly Score[])[],
    guess: string,
    rules: { readonly hard: boolean; readonly listed: boolean }
): Refusal | null {
    if (guess.length !== LENGTH || [...guess].some((each) => !KEYBOARDS[lang].join("").includes(each)))
        return "short";
    if (guesses.includes(guess)) return "repeated";
    if (rules.listed && !WORDS[lang].includes(guess)) return "unlisted";
    if (rules.hard)
        for (const [row, held] of guesses.entries()) {
            const marks = scores[row]!;
            // A letter found in its place stays there, and every found one is used
            if (marks.some((mark, at) => mark === 2 && guess[at] !== held[at])) return "hard";
            const found = [...held].filter((_, at) => marks[at]! > 0);
            const spare = [...guess];
            for (const letter of found) {
                const at = spare.indexOf(letter);
                if (at < 0) return "hard";
                spare.splice(at, 1);
            }
        }
    return null;
}

export type WordEvent = "guess" | "solve";

export interface WordState {
    readonly lang: Lang;
    readonly answer: string;
    /** The calendar day this is the daily word of, or null for practice. */
    readonly day: string | null;
    readonly mode: "race" | "coop";
    readonly players: number;
    readonly hard: boolean;
    readonly listed: boolean;
    /** One a seat in a race, one shared otherwise. */
    readonly boards: readonly (readonly string[])[];
    readonly turn: number;
    readonly last: { readonly seq: number; readonly event: WordEvent; readonly seat: number } | null;
    readonly winners: readonly number[] | null;
}

export const dailyWord = (lang: Lang, day: string): string =>
    pickOne(WORDS[lang], seeded(`word.${lang}.${day}`));

/** A match id every play of one daily word shares, so it is recorded once. */
export function dailyMatchId(lang: Lang, day: string): string {
    const random = seeded(`word-id.${lang}.${day}`);
    const hex = Array.from({ length: 32 }, () => Math.floor(random() * 16).toString(16)).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`;
}

export function startWord(
    rules: HouseRules,
    players: number,
    starter: number,
    options: { seed: string; now: number; locale?: string; rematch?: boolean }
): WordState {
    const lang = languageOf(rules, options.locale);
    const mode = players > 1 && rules.mode === "coop" ? "coop" : "race";
    // Another game after the day's word is practice: the day has one
    const day = rules.daily !== false && !options.rematch ? dayOf(options.now) : null;
    return {
        lang,
        answer: day ? dailyWord(lang, day) : pickOne(WORDS[lang], seeded(options.seed)),
        day,
        mode,
        players,
        hard: rules.hard === true,
        listed: rules.listed === true,
        boards: Array.from({ length: mode === "race" ? players : 1 }, () => []),
        turn: starter % players,
        last: null,
        winners: null
    };
}

export const boardOf = (state: Pick<WordState, "mode">, seat: number): number =>
    state.mode === "race" ? seat : 0;

/** The state after `seat` guesses, or null where they may not. */
export function makeGuess(state: WordState, seat: number, guess: string): WordState | null {
    if (state.winners || seat < 0 || seat >= state.players) return null;
    if (state.mode === "coop" && state.turn !== seat) return null;
    const at = boardOf(state, seat);
    const held = state.boards[at]!;
    if (held.length >= TRIES) return null;
    const scores = held.map((each) => scoreGuess(state.answer, each));
    if (refusal(state.lang, held, scores, guess, state)) return null;
    const boards = state.boards.map((board, index) => (index === at ? [...board, guess] : board));
    const solved = guess === state.answer;
    const spent = boards.every((board) => board.length >= TRIES);
    const everyone = Array.from({ length: state.players }, (_, index) => index);
    return {
        ...state,
        boards,
        turn: state.mode === "coop" ? (state.turn + 1) % state.players : state.turn,
        last: { seq: (state.last?.seq ?? 0) + 1, event: solved ? "solve" : "guess", seat },
        winners: solved ? (state.mode === "race" ? [seat] : everyone) : spent ? [] : null
    };
}

export interface WordBoard {
    readonly scores: readonly (readonly Score[])[];
    /** Null where they are another racer's and the game is not over. */
    readonly guesses: readonly string[] | null;
}

export interface WordView {
    readonly lang: Lang;
    readonly day: string | null;
    readonly mode: "race" | "coop";
    readonly hard: boolean;
    readonly listed: boolean;
    readonly boards: readonly WordBoard[];
    readonly turn: number;
    readonly last: WordState["last"];
    readonly winners: readonly number[] | null;
    /** Only once the game is over. */
    readonly answer: string | null;
}

export function wordView(state: WordState, seat: number | null): WordView {
    const over = state.winners !== null;
    return {
        lang: state.lang,
        day: state.day,
        mode: state.mode,
        hard: state.hard,
        listed: state.listed,
        boards: state.boards.map((guesses, index) => ({
            scores: guesses.map((each) => scoreGuess(state.answer, each)),
            guesses: over || state.mode === "coop" || index === seat ? guesses : null
        })),
        turn: state.turn,
        last: state.last,
        winners: state.winners,
        answer: over ? state.answer : null
    };
}

/** The result as text to paste anywhere: a row a guess, and no letters. */
export function shareText(
    title: string,
    board: WordBoard,
    day: string | null,
    solved: boolean
): string {
    const rows = board.scores.map((row) =>
        row.map((mark) => (mark === 2 ? "\u25a0" : mark === 1 ? "\u25a3" : "\u25a1")).join("")
    );
    const tries = `${solved ? board.scores.length : "X"}/${TRIES}`;
    return [[title, day, tries].filter(Boolean).join(" "), ...rows].join("\n");
}

/** The computer guesses a word its own marks allow; an easy one often strays. */
export function wordBot(
    state: WordState,
    seat: number,
    level: "easy" | "hard",
    random: Random
): string | null {
    if (state.winners || (state.mode === "coop" && state.turn !== seat)) return null;
    const held = state.boards[boardOf(state, seat)]!;
    if (held.length >= TRIES) return null;
    const scores = held.map((each) => scoreGuess(state.answer, each));
    const fits = (word: string) =>
        held.every((guess, row) => scoreGuess(word, guess).join() === scores[row]!.join());
    const usable = (word: string) => !refusal(state.lang, held, scores, word, state);
    const pool = shuffled(WORDS[state.lang], random);
    const stray = level === "easy" && random() < 0.6;
    return pool.find((word) => usable(word) && (stray || fits(word))) ?? pool.find(usable) ?? null;
}
