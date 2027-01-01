/**
 * Twin cards: turn two over and keep them when they are alike. In turns mode
 * one board is shared; in a race every seat has its own copy of the same deal.
 * The state is the server's: `memoryView` is all a seat is ever sent, and it
 * names no card that lies face down.
 */

import { levelRules } from "./levels";
import { dayOf, pickOne, seeded, shuffled, type Random } from "../puzzle/seeded";
import { bounded, choice, toggle, type HouseRules, type RuleOptions } from "../rules/options";

export const MEMORY_THEMES = ["animals", "food", "space", "shapes"] as const;
export type MemoryTheme = (typeof MEMORY_THEMES)[number];
/** Pictures in each theme: half the cards of the largest board. */
export const FACES = 18;
export const MEMORY_POWERS = ["peek", "shuffle", "freeze"] as const;
export type MemoryPower = (typeof MEMORY_POWERS)[number];
/** How long a freeze holds a rival in a race. */
export const FREEZE_MS = 5000;
/** The sightings an easy computer still remembers. */
const EASY_RECALL = 5;

export const MEMORY_OPTIONS: RuleOptions = {
    players: bounded(1, 4, 2),
    mode: choice("turns", "race"),
    size: choice("4x4", "4x3", "6x4", "6x6"),
    theme: choice(...MEMORY_THEMES),
    keepTurn: toggle(true),
    powers: toggle(false),
    daily: toggle(false)
};

interface Sighting {
    readonly card: number;
    readonly face: number;
}

export interface MemoryBoard {
    readonly deck: readonly number[];
    /** The seat that took each card, or null while it is in play. */
    readonly taken: readonly (number | null)[];
    /** The cards face up and not taken: one being paired, or a pair that was not. */
    readonly open: readonly number[];
    /** What everybody has been shown, oldest first. */
    readonly seen: readonly Sighting[];
    readonly moves: number;
    readonly frozenUntil: number;
}

export type MemoryEvent = "flip" | "match" | "miss" | MemoryPower;

export interface MemoryState {
    readonly mode: "turns" | "race";
    readonly players: number;
    readonly cols: number;
    readonly rows: number;
    readonly theme: MemoryTheme;
    readonly keepTurn: boolean;
    readonly boards: readonly MemoryBoard[];
    readonly turn: number;
    readonly pairs: readonly number[];
    readonly powers: readonly Readonly<Record<MemoryPower, number>>[];
    /** A card one seat alone is looking at. */
    readonly peek: { readonly seat: number; readonly card: number } | null;
    /** Seats a freeze makes sit their next turn out. */
    readonly skip: readonly boolean[];
    readonly last: {
        readonly seq: number;
        readonly event: MemoryEvent;
        readonly seat: number;
    } | null;
    readonly startedAt: number | null;
    readonly endedAt: number | null;
    /** Empty where a level was lost. */
    readonly winners: readonly number[] | null;
    /** The level of the path this table is, or null in free play. */
    readonly level: number | null;
}

export function startMemory(
    rules: HouseRules,
    players: number,
    starter: number,
    seed: string,
    now: number,
    level: number | null = null
): MemoryState {
    const path = level === null ? null : levelRules(level);
    const [cols, rows] = path
        ? [path.cols, path.rows]
        : (String(rules.size).split("x").map(Number) as [number, number]);
    const daily = !path && rules.daily === true;
    const random = seeded(daily ? `daily:${dayOf(now)}:${rules.size}` : seed);
    const faces = shuffled(
        Array.from({ length: FACES }, (_, face) => face),
        random
    ).slice(0, (cols * rows) / 2);
    const deck = shuffled([...faces, ...faces], random);
    const mode = rules.mode === "race" && players > 1 ? "race" : "turns";
    const board: MemoryBoard = {
        deck,
        taken: deck.map(() => null),
        open: [],
        seen: [],
        moves: 0,
        frozenUntil: 0
    };
    const charges = rules.powers === true ? 1 : 0;
    // Nobody to disturb when playing alone
    const rivals = players > 1 ? charges : 0;
    return {
        mode,
        players,
        cols,
        rows,
        theme: path
            ? MEMORY_THEMES[(path.level - 1) % MEMORY_THEMES.length]!
            : (rules.theme as MemoryTheme),
        keepTurn: rules.keepTurn !== false,
        boards: Array.from({ length: mode === "race" ? players : 1 }, () => board),
        turn: starter % players,
        pairs: Array.from({ length: players }, () => 0),
        powers: Array.from({ length: players }, () => ({
            peek: path ? path.peeks : charges,
            shuffle: rivals,
            freeze: rivals
        })),
        peek: null,
        skip: Array.from({ length: players }, () => false),
        last: null,
        startedAt: mode === "race" ? now : null,
        endedAt: null,
        winners: null,
        level: path?.level ?? null
    };
}

const boardOf = (state: MemoryState, seat: number) => (state.mode === "race" ? seat : 0);

const withBoard = (state: MemoryState, at: number, board: MemoryBoard): MemoryState => ({
    ...state,
    boards: state.boards.map((each, index) => (index === at ? board : each))
});

const stamp = (state: MemoryState, event: MemoryEvent, seat: number): MemoryState => ({
    ...state,
    last: { seq: (state.last?.seq ?? 0) + 1, event, seat }
});

/** The next seat to play, using up any freeze on the way. */
function pass(state: MemoryState): MemoryState {
    const skip = [...state.skip];
    let turn = (state.turn + 1) % state.players;
    while (skip[turn]) {
        skip[turn] = false;
        turn = (turn + 1) % state.players;
    }
    return { ...state, turn, skip };
}

const mayPlay = (state: MemoryState, seat: number, now: number) =>
    state.winners === null &&
    seat >= 0 &&
    seat < state.players &&
    (state.mode === "race" ? now >= state.boards[seat]!.frozenUntil : state.turn === seat);

/** The table with its level lost: over, and nobody's. */
const lost = (state: MemoryState, endedAt: number): MemoryState => ({
    ...state,
    winners: [],
    endedAt
});

/** The state after `seat` turns a card over, or null where it may not. */
export function flipCard(
    state: MemoryState,
    seat: number,
    card: number,
    now: number,
    random: Random = Math.random
): MemoryState | null {
    if (!mayPlay(state, seat, now)) return null;
    const path = state.level === null ? null : levelRules(state.level);
    // A card turned after the clock ran out ends the level instead
    if (path?.timeLimitMs && state.startedAt !== null && now - state.startedAt > path.timeLimitMs)
        return stamp(lost(state, state.startedAt + path.timeLimitMs), "miss", seat);
    const spentAll = (moves: number) => path?.moveLimit != null && moves >= path.moveLimit;
    const at = boardOf(state, seat);
    const board = state.boards[at]!;
    // A pair that did not match goes back before the next card comes up
    const open = board.open.length >= 2 ? [] : board.open;
    if (card >= board.deck.length || board.taken[card] !== null || open.includes(card)) return null;
    const face = board.deck[card]!;
    const seen = [...board.seen.filter((each) => each.card !== card), { card, face }];
    const next: MemoryState = { ...state, startedAt: state.startedAt ?? now };
    if (!open.length)
        return stamp(withBoard(next, at, { ...board, open: [card], seen }), "flip", seat);
    const first = open[0]!;
    // A peek lasts until its owner has tried a pair
    const peek = next.peek?.seat === seat ? null : next.peek;
    const moves = board.moves + 1;
    if (board.deck[first] !== face) {
        const missed = withBoard({ ...next, peek }, at, {
            ...board,
            open: [first, card],
            seen,
            moves
        });
        if (spentAll(moves)) return stamp(lost(missed, now), "miss", seat);
        return stamp(state.mode === "race" ? missed : pass(missed), "miss", seat);
    }
    const taken = board.taken.map((owner, index) =>
        index === first || index === card ? seat : owner
    );
    const pairs = state.pairs.map((count, index) => (index === seat ? count + 1 : count));
    let matched = withBoard({ ...next, peek, pairs }, at, {
        ...board,
        taken,
        open: [],
        seen,
        moves
    });
    if (taken.every((owner) => owner !== null)) {
        const best = Math.max(...pairs);
        const winners =
            state.mode === "race"
                ? [seat]
                : pairs.flatMap((count, index) => (count === best ? [index] : []));
        matched = { ...matched, winners, endedAt: now };
    } else if (spentAll(moves)) matched = lost(matched, now);
    else if (path?.shuffleEvery && pairs[seat]! % path.shuffleEvery === 0)
        matched = withBoard(matched, at, reshuffled(matched.boards[at]!, random));
    else if (state.mode === "turns" && !state.keepTurn) matched = pass(matched);
    return stamp(matched, "match", seat);
}

/** The cards of `board` still in play, dealt again among their own places. */
function reshuffled(board: MemoryBoard, random: Random): MemoryBoard {
    const places = board.deck.flatMap((_, card) => (board.taken[card] === null ? [card] : []));
    const faces = shuffled(
        places.map((card) => board.deck[card]!),
        random
    );
    const deck = [...board.deck];
    places.forEach((card, index) => (deck[card] = faces[index]!));
    return { ...board, deck, open: [], seen: [] };
}

/** The state after `seat` spends a power, or null where it may not. */
export function spendPower(
    state: MemoryState,
    seat: number,
    power: MemoryPower,
    card: number | undefined,
    now: number,
    random: Random
): MemoryState | null {
    if (!mayPlay(state, seat, now) || state.powers[seat]![power] < 1) return null;
    const spent: MemoryState = {
        ...state,
        startedAt: state.startedAt ?? now,
        powers: state.powers.map((held, index) =>
            index === seat ? { ...held, [power]: held[power] - 1 } : held
        )
    };
    if (power === "peek") {
        const board = state.boards[boardOf(state, seat)]!;
        if (card === undefined || card >= board.deck.length || board.taken[card] !== null)
            return null;
        return stamp({ ...spent, peek: { seat, card } }, power, seat);
    }
    if (power === "shuffle") {
        const boards = state.boards.map((board, index) =>
            state.mode === "race" && index === seat ? board : reshuffled(board, random)
        );
        return stamp({ ...spent, boards, peek: null }, power, seat);
    }
    if (state.mode === "race") {
        const boards = state.boards.map((board, index) =>
            index === seat ? board : { ...board, frozenUntil: now + FREEZE_MS }
        );
        return stamp({ ...spent, boards }, power, seat);
    }
    const next = (seat + 1) % state.players;
    const skip = state.skip.map((held, index) => held || index === next);
    return stamp({ ...spent, skip }, power, seat);
}

export interface MemoryView {
    readonly mode: "turns" | "race";
    readonly cols: number;
    readonly rows: number;
    readonly theme: MemoryTheme;
    /** The picture of each card this viewer can see, null for one face down.
     *  Empty for somebody only watching a race. */
    readonly cards: readonly (number | null)[];
    readonly taken: readonly (number | null)[];
    readonly open: readonly number[];
    readonly peeked: number | null;
    readonly turn: number;
    readonly pairs: readonly number[];
    readonly moves: number;
    readonly powers: Readonly<Record<MemoryPower, number>> | null;
    readonly frozenMs: number;
    readonly last: MemoryState["last"];
    readonly elapsedMs: number;
    readonly running: boolean;
    readonly winners: readonly number[] | null;
    readonly level: number | null;
}

export function memoryView(state: MemoryState, seat: number | null, now: number): MemoryView {
    // Every copy of a race is the same deal, so nobody watches another's cards
    const board =
        state.mode === "turns" ? state.boards[0]! : seat === null ? null : state.boards[seat]!;
    const peeked = seat !== null && state.peek?.seat === seat ? state.peek.card : null;
    const over = state.winners !== null;
    return {
        mode: state.mode,
        cols: state.cols,
        rows: state.rows,
        theme: state.theme,
        cards: board
            ? board.deck.map((face, card) =>
                  over || board.taken[card] !== null || board.open.includes(card) || card === peeked
                      ? face
                      : null
              )
            : [],
        taken: board?.taken ?? [],
        open: board?.open ?? [],
        peeked,
        turn: state.turn,
        pairs: state.pairs,
        moves: board?.moves ?? 0,
        powers: seat === null ? null : (state.powers[seat] ?? null),
        frozenMs: board ? Math.max(0, board.frozenUntil - now) : 0,
        last: state.last,
        elapsedMs: state.startedAt === null ? 0 : (state.endedAt ?? now) - state.startedAt,
        running: state.startedAt !== null && !over,
        winners: state.winners,
        level: state.level
    };
}

/** The card the computer turns over next, from what everybody has been shown:
 *  never from the deal itself. */
export function memoryBot(
    state: MemoryState,
    seat: number,
    level: "easy" | "hard",
    random: Random
): number | null {
    if (state.winners !== null || (state.mode === "turns" && state.turn !== seat)) return null;
    const board = state.boards[boardOf(state, seat)]!;
    const open = board.open.length === 1 ? board.open[0]! : null;
    const playable = board.deck.flatMap((_, card) =>
        board.taken[card] === null && card !== open ? [card] : []
    );
    if (!playable.length) return null;
    const recalled = (level === "easy" ? board.seen.slice(-EASY_RECALL) : board.seen).filter(
        (each) => board.taken[each.card] === null
    );
    if (open !== null) {
        const face = board.deck[open]!;
        const twin = recalled.find((each) => each.face === face && each.card !== open);
        if (twin) return twin.card;
    } else {
        const pair = recalled.find((each) =>
            recalled.some((other) => other.card !== each.card && other.face === each.face)
        );
        if (pair) return pair.card;
    }
    const known = new Set(recalled.map((each) => each.card));
    const fresh = playable.filter((card) => !known.has(card));
    return pickOne(fresh.length ? fresh : playable, random);
}
