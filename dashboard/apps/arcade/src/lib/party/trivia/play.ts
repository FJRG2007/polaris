/**
 * The trivia wheel on top of the quiz's question and reveal: which category the
 * wheel lands on, which question is asked, who may answer it and what each side
 * (a player, or a team) wins by it. Pure, and it holds the bank, so only the
 * server runs it.
 */

import * as options from "./options";
import type { Question } from "../schema";
import type { Match, Player } from "../engine";

export interface BankQuestion {
    readonly id: string;
    readonly category: options.Category;
    /** 1 easy, 2 medium, 3 hard; 0 for the host's own, asked at any difficulty. */
    readonly level: 0 | 1 | 2 | 3;
    readonly text: string;
    readonly options: readonly string[];
    readonly correct: readonly number[];
    /** Why, shown once the question closes. */
    readonly note: string | null;
    readonly image: string | null;
}

export interface Side {
    readonly id: string;
    /** Its team from 1, or null for a player on their own. */
    readonly team: number | null;
    score: number;
    /** Points from the question just asked. */
    gain: number;
    tokens: options.Category[];
    /** Whether it got the last question right; null where it was not asked. */
    right: boolean | null;
}

export interface TriviaState {
    readonly bank: readonly BankQuestion[];
    readonly used: readonly string[];
    readonly category: options.Category | null;
    readonly note: string | null;
    sides: Side[];
    /** The side whose turn it is, where sides take turns. */
    turn: number;
    /** Who may answer the open question. */
    eligible: readonly string[];
    /** Who has answered it, in order. */
    order: readonly string[];
}

export function createTrivia(bank: readonly BankQuestion[]): TriviaState {
    return {
        bank,
        used: [],
        category: null,
        note: null,
        sides: [],
        turn: 0,
        eligible: [],
        order: []
    };
}

/** The wheel's slices: what the rules enable and the bank has questions for.
 *  Every category where that leaves none. */
export function wheelCategories(match: Match): options.Category[] {
    const has = new Set(match.trivia!.bank.map((question) => question.category));
    const all: options.Category[] = [...options.CATEGORIES, "custom"];
    const present = all.filter((category) => has.has(category));
    const enabled = present.filter((category) => match.rules[category] !== false);
    return enabled.length ? enabled : present;
}

const newSide = (id: string, team: number | null): Side => ({
    id,
    team,
    score: 0,
    gain: 0,
    tokens: [],
    right: null
});

/** Seats somebody who arrives mid game: on the smallest team, or their own side. */
export function seatSide(match: Match, player: Player) {
    const state = match.trivia!;
    if (!options.teamCount(match.rules)) {
        state.sides.push(newSide(player.id, null));
        player.side = player.id;
        return;
    }
    const size = (side: Side) => match.players.filter((each) => each.side === side.id).length;
    const smallest = state.sides.reduce((best, side) => (size(side) < size(best) ? side : best));
    player.side = smallest.id;
    player.score = smallest.score;
}

/** Deals everyone to their sides for a new game, or false where the rules ask
 *  for teams and there are not enough players. */
export function formSides(match: Match): boolean {
    if (match.players.length < options.playersNeeded(match.rules)) return false;
    const teams = options.teamCount(match.rules);
    const sides = teams
        ? Array.from({ length: teams }, (_, index) => newSide(`team-${index + 1}`, index + 1))
        : match.players.map((player) => newSide(player.id, null));
    for (const [index, player] of match.players.entries()) {
        player.score = 0;
        player.side = sides[index % sides.length]!.id;
    }
    match.trivia = { ...match.trivia!, category: null, turn: 0, sides };
    return true;
}

const pick = <T>(from: readonly T[], random: () => number): T =>
    from[Math.floor(random() * from.length)]!;

function shuffled(length: number, random: () => number): number[] {
    const order = Array.from({ length }, (_, index) => index);
    for (let index = length - 1; index > 0; index -= 1) {
        const other = Math.floor(random() * (index + 1));
        [order[index], order[other]] = [order[other]!, order[index]!];
    }
    return order;
}

const LEVELS: Readonly<Record<string, number>> = { easy: 1, medium: 2, hard: 3 };

/** Spins the wheel and takes a question of where it lands, one not asked yet
 *  while there is one. */
export function draw(match: Match, random: () => number): Question {
    const state = match.trivia!;
    const category = pick(wheelCategories(match), random);
    const level = LEVELS[String(match.rules.difficulty)];
    const pool = state.bank.filter((question) => question.category === category);
    const used = new Set(state.used);
    const fitting = pool.filter((each) => !level || !each.level || each.level === level);
    const wanted = fitting.length ? fitting : pool;
    const fresh = wanted.filter((question) => !used.has(question.id));
    const chosen = pick(fresh.length ? fresh : wanted, random);
    const order = shuffled(chosen.options.length, random);
    match.trivia = { ...state, used: [...state.used, chosen.id], category, note: chosen.note };
    return {
        text: chosen.text,
        options: order.map((index) => chosen.options[index]!),
        correct: order.flatMap((from, to) => (chosen.correct.includes(from) ? [to] : [])),
        seconds: Number(match.rules.seconds),
        image: chosen.image
    };
}

const membersOf = (match: Match, side: Side) =>
    match.players.filter((player) => player.side === side.id);

/** Who answers the question now being asked. One device is passed to one player
 *  of each side, a different one each round. */
export function chooseEligible(match: Match, round: number) {
    const state = match.trivia!;
    const asked =
        match.rules.play === "takeTurns"
            ? [state.sides[state.turn]!]
            : state.sides.filter((side) => membersOf(match, side).length);
    state.eligible = asked.flatMap((side) => {
        const members = membersOf(match, side);
        const chosen = match.turns ? [members[round % members.length]!] : members;
        return chosen.map((player) => player.id);
    });
    state.order = [];
    for (const side of state.sides) {
        side.gain = 0;
        side.right = null;
    }
}

const byFirst = (match: Match) => match.rules.teamAnswer !== "majority";

/** Whether this player's answer still counts for something. */
export function mayAnswer(match: Match, playerId: string): boolean {
    const state = match.trivia!;
    const player = match.players.find((each) => each.id === playerId);
    if (!player || player.choice !== null || !state.eligible.includes(playerId)) return false;
    if (!options.teamCount(match.rules) || !byFirst(match)) return true;
    return !match.players.some((each) => each.side === player.side && each.choice !== null);
}

/** Whether nobody's answer is waited for any more. */
export const allAnswered = (match: Match): boolean =>
    match.trivia!.eligible.every((id) => !mayAnswer(match, id));

/** Closes the question: each side's answer is its first one, or the one most
 *  of it chose (the earliest of those tied). */
export function settle(match: Match, correct: readonly number[]) {
    const state = match.trivia!;
    const players = new Map(match.players.map((player) => [player.id, player]));
    for (const side of state.sides) {
        const asked = state.eligible.some((id) => players.get(id)?.side === side.id);
        const given = state.order.flatMap((id) => {
            const player = players.get(id);
            return player?.side === side.id ? [player] : [];
        });
        const votes = (choice: number | null) => given.filter((each) => each.choice === choice);
        const answer = byFirst(match)
            ? given[0]
            : given.reduce<Player | undefined>(
                  (best, each) =>
                      !best || votes(each.choice).length > votes(best.choice).length ? each : best,
                  undefined
              );
        const right = answer !== undefined && correct.includes(answer.choice!);
        const counted = !answer ? [] : byFirst(match) ? [answer] : votes(answer.choice);
        const total = counted.reduce((sum, each) => sum + each.gain, 0);
        side.right = asked ? right : null;
        side.gain = right ? Math.round(total / counted.length) : 0;
        side.score += side.gain;
        if (right && state.category && !side.tokens.includes(state.category))
            side.tokens = [...side.tokens, state.category];
    }
    for (const player of match.players) {
        const side = state.sides.find((each) => each.id === player.side);
        player.score = side?.score ?? player.score;
        player.gain = side?.gain ?? 0;
    }
}

/** Whether the game ends here: a side holds every token, or the rounds ran out. */
export function finished(match: Match): boolean {
    if (match.index + 1 >= Number(match.rules.rounds)) return true;
    if (match.rules.goal !== "tokens") return false;
    const slices = wheelCategories(match);
    return match.trivia!.sides.some((side) => slices.every((each) => side.tokens.includes(each)));
}

/** Moves the turn on. Going for tokens, a side that answers right plays again. */
export function passWheel(match: Match) {
    const state = match.trivia!;
    if (match.rules.play !== "takeTurns") return;
    if (match.rules.goal === "tokens" && state.sides[state.turn]?.right) return;
    for (let step = 1; step <= state.sides.length; step += 1) {
        const next = (state.turn + step) % state.sides.length;
        if (!membersOf(match, state.sides[next]!).length) continue;
        state.turn = next;
        return;
    }
}

/** Takes a player who left off the question and, alone on their side, off the
 *  board. */
export function unseatSide(match: Match, playerId: string) {
    const state = match.trivia!;
    state.eligible = state.eligible.filter((id) => id !== playerId);
    state.order = state.order.filter((id) => id !== playerId);
    const gone = state.sides.findIndex((side) => side.id === playerId);
    if (gone >= 0) {
        state.sides = state.sides.filter((_, index) => index !== gone);
        if (gone < state.turn) state.turn -= 1;
    }
    if (state.turn >= state.sides.length) state.turn = 0;
    const turn = state.sides[state.turn];
    if (turn && !membersOf(match, turn).length) passWheel(match);
}

/** Sides from first to last: by tokens where they are the goal, then score. */
export function ranking(match: Match): Side[] {
    const tokens = (side: Side) => (match.rules.goal === "tokens" ? side.tokens.length : 0);
    return [...match.trivia!.sides].sort((a, b) => tokens(b) - tokens(a) || b.score - a.score);
}

export interface SideView {
    readonly id: string;
    readonly team: number | null;
    /** A player's name, or a team's members. */
    readonly name: string;
    readonly score: number;
    readonly gain: number;
    readonly tokens: readonly options.Category[];
    readonly right: boolean | null;
}

export interface TriviaView {
    readonly categories: readonly options.Category[];
    /** Where the wheel landed, once the question is shown. */
    readonly category: options.Category | null;
    /** How much longer the wheel turns. */
    readonly spinMs: number;
    /** Ranked. Everyone's to the host, the first few and their own to others. */
    readonly sides: readonly SideView[];
    readonly yourSide: string | null;
    readonly turnSide: string | null;
    /** On one device, who it is passed to. */
    readonly answerer: string | null;
    readonly mayAnswer: boolean;
    readonly note: string | null;
}

export function triviaView(
    match: Match,
    viewer: { readonly host: boolean; readonly playerId: string | null },
    now: number,
    limit: number
): TriviaView {
    const state = match.trivia!;
    const me = match.players.find((each) => each.id === viewer.playerId);
    const open = match.phase === "question";
    const hidden = match.turns && open && match.deadline === null;
    const ranked = ranking(match);
    const shown = viewer.host
        ? ranked
        : ranked.filter((side, index) => index < limit || side.id === me?.side);
    return {
        categories: wheelCategories(match),
        category: hidden ? null : state.category,
        spinMs: open && match.deadline !== null ? Math.max(0, match.askedAt - now) : 0,
        sides: shown.map(({ id, team, score, gain, tokens, right }) => ({
            id,
            team,
            name: match.players
                .filter((player) => player.side === id)
                .map((player) => player.name)
                .join(", "),
            score,
            gain: open ? 0 : gain,
            tokens,
            right: open ? null : right
        })),
        yourSide: me?.side ?? null,
        turnSide: match.rules.play === "takeTurns" ? (state.sides[state.turn]?.id ?? null) : null,
        answerer: match.turns
            ? (match.players.find((each) => each.id === state.eligible[match.answering])?.name ??
              null)
            : null,
        mayAnswer: open && me !== undefined && mayAnswer(match, me.id),
        note: match.phase === "reveal" ? state.note : null
    };
}
