/**
 * The drawing game: one player draws a word picked from a few, the others type
 * it in the match chat, and everybody draws once a round. Pure, and held by the
 * server: only `drawView` of it ever leaves.
 */

import { judgeGuess } from "./guess";
import { CHOOSE_MS, REVEAL_MS } from "./options";
import type { HouseRules } from "../rules/options";
import { applyInk, type InkChange, type InkOp } from "./ink";
import { BUILT_IN_WORDS, customWord, WORD_LANGUAGES, wordText, type WordLanguage } from "./words";

export type DrawStage = "choosing" | "drawing" | "reveal" | "over";

export interface DrawState {
    readonly stage: DrawStage;
    /** Counts every turn of the game, so a change meant for another is refused. */
    readonly turn: number;
    readonly cycle: number;
    /** Who has drawn this round. */
    readonly done: readonly string[];
    readonly drawer: string;
    readonly choices: readonly string[];
    readonly word: string | null;
    /** Words already offered, not offered again while others are left. */
    readonly used: readonly string[];
    /** Which letters a hint opens first: one number per position. */
    readonly order: readonly number[];
    readonly startedAt: number;
    readonly endsAt: number;
    /** Hints shown so far. */
    readonly hints: number;
    /** Points of each player who has guessed this turn, first first. */
    readonly guessed: Readonly<Record<string, number>>;
    readonly ops: readonly InkOp[];
    /** Seats that won, once over. */
    readonly winners: readonly number[] | null;
}

export interface Drawn {
    readonly state: DrawState;
    /** Points this step gave, by player. */
    readonly points: Readonly<Record<string, number>>;
}

interface Seated {
    readonly id: string;
    readonly score: number;
}

/** When each hint comes, as a share of the drawing time. */
const HINT_AT = [0.45, 0.65, 0.8] as const;
const MAX_WORD_CHARS = 40;
const GUESS_BASE = 100;
const GUESS_SPEED = 200;
const DRAWER_POINTS = 50;

const rounds = (rules: HouseRules) => Number(rules.rounds);
export const drawSeconds = (rules: HouseRules) => Number(rules.seconds);

/** The words a match may offer. */
function pool(rules: HouseRules, own: readonly string[]): string[] {
    const custom = own.map(customWord);
    return rules.customOnly === true ? custom : [...BUILT_IN_WORDS, ...custom];
}

/** Whether a game may start with these words. */
export const enoughWords = (rules: HouseRules, own: readonly string[]): boolean =>
    pool(rules, own).length >= Number(rules.choices);

function choices(
    rules: HouseRules,
    own: readonly string[],
    used: readonly string[],
    random: () => number
): { picked: string[]; used: string[] } {
    const count = Number(rules.choices);
    const all = pool(rules, own);
    let left = all.filter((word) => !used.includes(word));
    let seen = [...used];
    // Every word has had its go: they are all new again
    if (left.length < count) {
        left = all;
        seen = [];
    }
    const picked: string[] = [];
    while (picked.length < count && left.length) {
        const [word] = left.splice(Math.floor(random() * left.length), 1);
        picked.push(word!);
    }
    return { picked, used: [...seen, ...picked] };
}

function turnFor(
    before: Pick<DrawState, "turn" | "cycle" | "done" | "used">,
    drawer: string,
    rules: HouseRules,
    own: readonly string[],
    now: number,
    random: () => number
): DrawState {
    const offered = choices(rules, own, before.used, random);
    return {
        stage: "choosing",
        turn: before.turn + 1,
        cycle: before.cycle,
        done: [...before.done, drawer],
        drawer,
        choices: offered.picked,
        word: null,
        used: offered.used,
        order: [],
        startedAt: now,
        endsAt: now + CHOOSE_MS,
        hints: 0,
        guessed: {},
        ops: [],
        winners: null
    };
}

export function startDraw(
    players: readonly Seated[],
    rules: HouseRules,
    own: readonly string[],
    now: number,
    random: () => number
): DrawState {
    const fresh = { turn: 0, cycle: 1, done: [], used: [] };
    return turnFor(fresh, players[0]!.id, rules, own, now, random);
}

/** The next player's turn, the next round, or the end of the game. */
export function nextTurn(
    state: DrawState,
    players: readonly Seated[],
    rules: HouseRules,
    own: readonly string[],
    now: number,
    random: () => number
): DrawState {
    const waiting = players.find((player) => !state.done.includes(player.id));
    if (waiting) return turnFor(state, waiting.id, rules, own, now, random);
    if (state.cycle < rounds(rules)) {
        const fresh = { ...state, cycle: state.cycle + 1, done: [] };
        return turnFor(fresh, players[0]!.id, rules, own, now, random);
    }
    const top = Math.max(...players.map((player) => player.score));
    return {
        ...state,
        stage: "over",
        winners: players.flatMap((player, seat) => (player.score === top ? [seat] : []))
    };
}

export function pickWord(
    state: DrawState,
    choice: number,
    rules: HouseRules,
    now: number,
    random: () => number
): DrawState | null {
    const word = state.choices[choice];
    if (state.stage !== "choosing" || word === undefined) return null;
    return {
        ...state,
        stage: "drawing",
        word,
        order: Array.from({ length: MAX_WORD_CHARS }, random),
        startedAt: now,
        endsAt: now + drawSeconds(rules) * 1000
    };
}

export function reveal(state: DrawState, now: number): DrawState {
    return { ...state, stage: "reveal", startedAt: now, endsAt: now + REVEAL_MS };
}

/** When the game next has something to do on its own. */
export function wakeAt(state: DrawState, rules: HouseRules): number | null {
    if (state.stage === "over") return null;
    if (state.stage !== "drawing" || rules.hints === false) return state.endsAt;
    const at = HINT_AT[state.hints];
    return at === undefined
        ? state.endsAt
        : state.startedAt + Math.round((state.endsAt - state.startedAt) * at);
}

/** What is due at `now`: a word picked for a slow drawer, a hint, the end of a
 *  turn or the next one. */
export function tickDraw(
    state: DrawState,
    players: readonly Seated[],
    rules: HouseRules,
    own: readonly string[],
    now: number,
    random: () => number
): DrawState | null {
    if (state.stage === "over") return null;
    if (now >= state.endsAt) {
        if (state.stage === "choosing") return pickWord(state, 0, rules, now, random);
        if (state.stage === "drawing") return reveal(state, now);
        return nextTurn(state, players, rules, own, now, random);
    }
    const due = wakeAt(state, rules);
    if (due === null || now < due) return null;
    return { ...state, hints: state.hints + 1 };
}

export function drawInk(state: DrawState, turn: number, change: InkChange): DrawState | null {
    if (state.stage !== "drawing" || state.turn !== turn) return null;
    const ops = applyInk(state.ops, change);
    return ops && { ...state, ops };
}

/** Whether every player but the drawer has guessed. */
export const allGuessed = (state: DrawState, players: readonly { readonly id: string }[]) =>
    players.every((player) => player.id === state.drawer || player.id in state.guessed);

/** Who already knows the word of the turn being drawn. */
export const knows = (state: DrawState, playerId: string): boolean =>
    playerId === state.drawer || playerId in state.guessed;

/**
 * A line typed in the chat. `open` is talk anybody may read; anything else
 * would give the word away, so only those who know it may read it, and `right`
 * is set where it scored.
 */
export function guess(
    state: DrawState,
    players: readonly { readonly id: string }[],
    playerId: string,
    line: string,
    now: number
): { open: boolean; right: Drawn | null } {
    const { word } = state;
    if (state.stage !== "drawing" || word === null) return { open: true, right: null };
    if (knows(state, playerId)) return { open: false, right: null };
    const names = WORD_LANGUAGES.map((language) => wordText(word, language));
    const judged = judgeGuess(line, names);
    if (judged !== "exact") return { open: judged === "miss", right: null };
    if (now >= state.endsAt) return { open: false, right: null };
    const left = (state.endsAt - now) / (state.endsAt - state.startedAt);
    const gained = GUESS_BASE + Math.round(GUESS_SPEED * left);
    const next = { ...state, guessed: { ...state.guessed, [playerId]: gained } };
    return {
        open: false,
        right: {
            state: allGuessed(next, players) ? reveal(next, now) : next,
            points: { [playerId]: gained, [state.drawer]: DRAWER_POINTS }
        }
    };
}

const isLetter = (char: string) => /[\p{L}\p{N}]/u.test(char);

/** The word with its hidden letters as underscores. */
export function maskWord(word: string, order: readonly number[], hints: number): string {
    const chars = [...word];
    const letters = chars.flatMap((char, index) => (isLetter(char) ? [index] : []));
    // A short word keeps most of itself hidden
    const open = new Set(
        [...letters]
            .sort((a, b) => (order[a] ?? 0) - (order[b] ?? 0))
            .slice(0, Math.min(hints, Math.floor((letters.length - 1) / 2)))
    );
    return chars.map((char, index) => (isLetter(char) && !open.has(index) ? "_" : char)).join("");
}

export interface DrawView {
    /** `lobby` before the first turn. */
    readonly stage: DrawStage | "lobby";
    readonly turn: number;
    readonly cycle: number;
    readonly rounds: number;
    readonly drawer: string | null;
    readonly seconds: number;
    readonly remainingMs: number | null;
    /** To the drawer while choosing. */
    readonly choices: readonly string[] | null;
    /** To the drawer, who has guessed, and everyone once the turn ends. */
    readonly word: string | null;
    /** To everyone else, in each language a word may be read in. */
    readonly mask: Readonly<Record<WordLanguage, string>> | null;
    readonly guessed: Readonly<Record<string, number>>;
    readonly ops: readonly InkOp[];
    readonly winners: readonly number[] | null;
    /** How many words the host added, and the words themselves to the host. */
    readonly ownCount: number;
    readonly own: readonly string[] | null;
    /** Whether there are words enough to start. */
    readonly ready: boolean;
}

export function drawView(
    state: DrawState | null,
    viewer: { readonly host: boolean; readonly playerId: string | null },
    rules: HouseRules,
    own: readonly string[],
    now: number
): DrawView {
    const shared = {
        rounds: rounds(rules),
        ownCount: own.length,
        own: viewer.host ? own : null,
        ready: enoughWords(rules, own)
    };
    if (!state)
        return {
            ...shared,
            stage: "lobby",
            turn: 0,
            cycle: 1,
            drawer: null,
            seconds: drawSeconds(rules),
            remainingMs: null,
            choices: null,
            word: null,
            mask: null,
            guessed: {},
            ops: [],
            winners: null
        };
    const { stage, word, drawer } = state;
    const told =
        stage === "reveal" ||
        stage === "over" ||
        (viewer.playerId !== null && knows(state, viewer.playerId));
    return {
        ...shared,
        stage,
        turn: state.turn,
        cycle: state.cycle,
        drawer,
        seconds: stage === "choosing" ? CHOOSE_MS / 1000 : drawSeconds(rules),
        remainingMs: stage === "over" ? null : Math.max(0, state.endsAt - now),
        choices: stage === "choosing" && viewer.playerId === drawer ? state.choices : null,
        word: told ? word : null,
        mask:
            !told && word !== null
                ? {
                      en: maskWord(wordText(word, "en"), state.order, state.hints),
                      es: maskWord(wordText(word, "es"), state.order, state.hints)
                  }
                : null,
        guessed: state.guessed,
        ops: state.ops,
        winners: state.winners
    };
}
