/**
 * One party game as a state machine: who is in it, whose turn it is, and what
 * each person may see of it. Pure, so the server runs it for people on their
 * own devices and the screen runs the same one for a game played on one device.
 *
 * A board game may be played on a clock: each player has a bank of time that
 * runs only on their turn, and running out of it loses the game. The computer
 * has no clock, and placing a fleet costs no time.
 */

import * as sea from "./rules/sea";
import type { Position } from "./boards/types";
import { isBoardKind, playMove, RULES } from "./boards/rules";
import * as race from "./race/rules";
import * as mines from "./mines/rules";
import * as word from "./word/rules";
import * as reaction from "./reaction/rules";
import * as bingo from "./bingo/rules";
import * as dominoes from "./dominoes/rules";
import * as pool from "./pool/rules";
import * as memory from "./memory/rules";
import * as draw from "./draw/game";
import { DRAW_PLAYERS } from "./draw/options";
import { freshSeed } from "./puzzle/seeded";
import type { RaceState } from "./race/types";
import type { HouseRules } from "./rules/options";
import * as grid from "./rules/grid";
import { quizPoints } from "./rules/quiz";
import * as trivia from "./trivia/play";
import { SPIN_MS } from "./trivia/options";
import * as chess from "./chess/match";
import * as shed from "./shed/game";
import * as brisca from "./brisca/game";
import * as chinchon from "./chinchon/game";
import type { ChessState } from "./chess/game";
import { parseChessRules } from "./chess/options";
import type { Action, PartyKind, Quiz } from "./schema";
import { MAX_LOCAL_PLAYERS, MAX_QUIZ_PLAYERS } from "./schema";
import { defaultRules, gameOptions, parseRules } from "./house-rules";
import { stampTurn } from "./turns";
import { record, type HistoryEntry } from "./history";
import { canResign, resignSeat } from "./resign";
import { armsFor, colorOf } from "./race/parchis";
import { assignColors, colorCount, type ColorWish } from "./colors";

/** A question stays open, and its answer shown, at least this long: a second
 *  press of the same button never skips the step it just opened. */
export const MIN_STEP_MS = 600;
/** The best players everyone is shown; the host is sent all of them. */
export const STANDINGS = 10;

export type Phase = "lobby" | "placing" | "question" | "reveal" | "playing" | "over";

export interface Player {
    readonly id: string;
    readonly name: string;
    readonly computer: boolean;
    score: number;
    /** Points from the question just asked. */
    gain: number;
    choice: number | null;
    /** The side it plays for on the trivia wheel. */
    side?: string;
    /** The color they asked for; none keeps the game's standard. */
    color?: ColorWish;
}

/** The last thing fired or scanned at sea, for the screens to play out. */
export interface Strike {
    /** Counts the strikes of a round, so two alike are told apart. */
    readonly seq: number;
    readonly by: grid.Seat;
    readonly weapon: sea.Weapon;
    readonly cell: number;
    readonly horizontal: boolean;
    /** What was fired at, in order; for a sonar, what was scanned. */
    readonly cells: readonly number[];
    readonly hit: boolean;
    readonly sank: boolean;
}

export interface Ping {
    readonly cell: number;
    readonly found: boolean;
}

export interface Match {
    readonly kind: PartyKind;
    /** A quiz on one device: players answer one after another. */
    readonly turns: boolean;
    /** The questions asked; on the trivia wheel, added to as it spins. */
    quiz: Quiz | null;
    /** The trivia wheel's game, held by the server only. */
    trivia: trivia.TriviaState | null;
    /** The house rules it is played by, whole and checked. */
    rules: HouseRules;
    /** The race games, whose rules live in `race`. */
    race: RaceState | null;
    chess: ChessState | null;
    /** The card game, hands and all: only `shedView` of it ever leaves. */
    shed: shed.ShedState | null;
    /** The Spanish deck games, each seen only through its own view. */
    brisca: brisca.BriscaState | null;
    chinchon: chinchon.ChinchonState | null;
    /** The puzzle games, whose rules live in `memory` and `mines`. */
    /** The level of the Twin cards path this match is, where it is one. */
    level?: number;
    memory: memory.MemoryState | null;
    mines: mines.MinesState | null;
    word: word.WordState | null;
    reaction: reaction.ReactionState | null;
    /** The reader's language, where the deal depends on it. */
    locale?: string;
    /** The drawing game, word and all: only `drawView` of it ever leaves. */
    draw: draw.DrawState | null;
    /** The drawing game's words added by the host. */
    words: readonly string[];
    bingo: bingo.BingoState | null;
    /** Hands and all: only `dominoesView` of it ever leaves. */
    dominoes: dominoes.DominoesState | null;
    pool: pool.PoolState | null;
    /** What a puzzle is dealt from; a fresh one each round where left out. */
    seed?: string;
    /** Each seat's color in the round, by its place in the game's list. */
    colors: number[];
    /** Whether a seat that asked for no color is given a random one. */
    readonly drawColors: boolean;
    phase: Phase;
    players: Player[];
    // Quiz
    index: number;
    askedAt: number;
    deadline: number | null;
    /** When the question last opened or closed. */
    steppedAt: number;
    /** In turns mode, whose turn it is to answer. */
    answering: number;
    // Board games: seats are the first two players
    board: grid.Cell[];
    /** The board classics, whose rules live in `boards`. */
    position: Position | null;
    fleets: [sea.Ship[] | null, sea.Ship[] | null];
    /** The shots each seat has fired at the other. */
    shots: [number[], number[]];
    turn: grid.Seat;
    starter: grid.Seat;
    winner: grid.Seat | "draw" | null;
    line: number[];
    /** The last cell played or shot at. */
    last: number | null;
    /** The specials each seat still holds. */
    arsenals: [sea.Arsenal, sea.Arsenal];
    /** The sonar scans each seat has made of the other. */
    pings: [Ping[], Ping[]];
    strike: Strike | null;
    /** Each player's time for a game, or 0 for no clock. */
    clockMs: number;
    /** What each seat has left, as of the start of the running turn. */
    banks: [number, number];
    /** Whether the game ended because somebody's time ran out. */
    timedOut: boolean;
    /** The turn timer: when the running turn's time is up, and which turn it is. */
    turnDue: number | null;
    turnKey: string | null;
    /** Turns each seat has let run out in a row. */
    timeouts: readonly number[];
    /** The language of the built-in questions, where they can be swapped. */
    contentLanguage: "en" | "es" | null;
    /** What has happened in the round, a line a step. */
    history: readonly HistoryEntry[];
}

/** Who is asking: the one running the game, one of its players, or both. */
export interface Actor {
    readonly host: boolean;
    readonly playerId: string | null;
}

/** Whether the game asks questions: a host runs it for any number of players. */
export const isAsking = (kind: PartyKind): boolean => kind === "quiz" || kind === "trivia";

/** The games played with a hand of cards nobody else sees. */
export const isCardKind = (kind: PartyKind): kind is "shed" | "brisca" | "chinchon" =>
    kind === "shed" || kind === "brisca" || kind === "chinchon";

/** The games one to four may play, every seat on the same footing. */
export const isPuzzleKind = (kind: PartyKind): kind is "memory" | "mines" | "word" | "reaction" =>
    kind === "memory" || kind === "mines" || kind === "word" || kind === "reaction";

/** Bingo and dominoes: a table of several, dealt and played on their own terms. */
export const isTableKind = (kind: PartyKind): kind is "bingo" | "dominoes" =>
    kind === "bingo" || kind === "dominoes";

/** The players a table needs before its host may start it short of full, or 0
 *  for a game that only starts full. */
export function fewestToStart(kind: PartyKind): number {
    if (kind === "bingo" || isPuzzleKind(kind)) return 1;
    return race.isRaceKind(kind) || isCardKind(kind) || isTableKind(kind) || kind === "draw" ? 2 : 0;
}

/** The rules for a table started with `count` players short of its seats: the
 *  game is played for those there, or null where its rules have no such count. */
function seatedFor(kind: PartyKind, rules: HouseRules, count: number): HouseRules | null {
    const option = gameOptions(kind).players;
    // A bingo hall keeps its seats open: players still walk in
    if (!option || kind === "bingo") return rules;
    if (option.type === "number")
        return count >= option.min && count <= option.max ? { ...rules, players: count } : rules;
    if (option.type !== "choice") return rules;
    return option.values.includes(String(count)) ? { ...rules, players: String(count) } : null;
}

export function shapeOf(kind: PartyKind, rules?: HouseRules): grid.GridShape {
    return grid.gridShape(kind === "four", rules);
}

export function maxPlayers(
    match: Pick<Match, "kind" | "turns"> & { readonly rules?: HouseRules }
): number {
    if (race.isRaceKind(match.kind))
        return race.raceSeats(match.rules ?? race.raceDefaults(match.kind));
    if (match.kind === "draw") return DRAW_PLAYERS;
    if (isCardKind(match.kind))
        return Number((match.rules ?? defaultRules(match.kind)).players);
    if (match.kind === "bingo") return bingo.MAX_BINGO_PLAYERS;
    if (match.kind === "dominoes") return Number((match.rules ?? defaultRules(match.kind)).players);
    if (isPuzzleKind(match.kind))
        return Number((match.rules ?? defaultRules(match.kind)).players);
    if (match.kind === "pool") return match.rules?.teams ? 4 : 2;
    if (!isAsking(match.kind)) return 2;
    return match.turns ? MAX_LOCAL_PLAYERS : MAX_QUIZ_PLAYERS;
}

export function createMatch(
    kind: PartyKind,
    options: {
        quiz?: Quiz | null;
        turns?: boolean;
        rules?: HouseRules;
        /** The questions the trivia wheel draws from. */
        bank?: readonly trivia.BankQuestion[];
        seed?: string;
        drawColors?: boolean;
        /** A level of the Twin cards path. */
        level?: number;
        locale?: string;
    } = {}
): Match {
    const rules = options.rules ?? defaultRules(kind);
    return {
        rules,
        kind,
        chess: null,
        memory: null,
        mines: null,
        word: null,
        reaction: null,
        locale: options.locale,
        draw: null,
        words: [],
        bingo: null,
        dominoes: null,
        pool: null,
        seed: options.seed,
        level: options.level,
        colors: [],
        drawColors: options.drawColors ?? false,
        turns: options.turns ?? false,
        quiz: options.bank ? { title: "", questions: [] } : (options.quiz ?? null),
        trivia: options.bank ? trivia.createTrivia(options.bank) : null,
        race: null,
        shed: null,
        brisca: null,
        chinchon: null,
        phase: "lobby",
        players: [],
        index: 0,
        askedAt: 0,
        deadline: null,
        steppedAt: 0,
        answering: 0,
        board: grid.emptyBoard(shapeOf(kind, rules)),
        position: null,
        fleets: [null, null],
        shots: [[], []],
        turn: 0,
        starter: 0,
        winner: null,
        line: [],
        last: null,
        arsenals: [sea.ARSENAL, sea.ARSENAL],
        pings: [[], []],
        strike: null,
        clockMs: 0,
        banks: [0, 0],
        timedOut: false,
        turnDue: null,
        turnKey: null,
        timeouts: [],
        history: [],
        contentLanguage: null
    };
}

function copy(match: Match): Match {
    return {
        ...match,
        players: match.players.map((player) => ({ ...player })),
        board: [...match.board],
        fleets: [match.fleets[0], match.fleets[1]],
        shots: [[...match.shots[0]], [...match.shots[1]]],
        arsenals: [match.arsenals[0], match.arsenals[1]],
        pings: [[...match.pings[0]], [...match.pings[1]]],
        banks: [match.banks[0], match.banks[1]],
        trivia: match.trivia && {
            ...match.trivia,
            sides: match.trivia.sides.map((side) => ({ ...side }))
        }
    };
}

/** Seats a player, or null where the game takes no more or the name is taken. A
 *  board game starts by itself once both seats are filled. */
export function joinMatch(
    match: Match,
    player: { id: string; name: string; computer?: boolean; color?: ColorWish },
    now = Date.now()
): Match | null {
    const taken = player.name.toLocaleLowerCase();
    if (match.players.some((other) => other.name.toLocaleLowerCase() === taken)) return null;
    // A person who arrives takes over a computer's seat, in the lobby or during
    // the game, rather than being told every seat is taken
    const closed =
        match.players.length >= maxPlayers(match) ||
        (!isAsking(match.kind) && match.kind !== "draw" && match.phase !== "lobby");
    const bot = match.players.map((other) => other.computer).lastIndexOf(true);
    if (closed && bot >= 0 && !player.computer && !isAsking(match.kind) && match.phase !== "over") {
        const next = copy(match);
        const seat = next.players[bot]!;
        next.players[bot] = { ...seat, id: player.id, name: player.name, computer: false };
        return next;
    }
    if (match.players.length >= maxPlayers(match) || match.phase === "over") return null;
    // A drawing game is joined at any time, from the turn under way
    if (!isAsking(match.kind) && match.kind !== "draw" && match.phase !== "lobby") return null;
    const name = player.name.toLocaleLowerCase();
    if (match.players.some((other) => other.name.toLocaleLowerCase() === name)) return null;
    const next = copy(match);
    next.players.push({
        id: player.id,
        name: player.name,
        computer: player.computer ?? false,
        score: 0,
        gain: 0,
        choice: null,
        ...(player.color === undefined ? {} : { color: player.color })
    });
    if (next.trivia && next.phase !== "lobby") trivia.seatSide(next, next.players.at(-1)!);
    const full = !isAsking(next.kind) && next.players.length === maxPlayers(next);
    // A drawing game waits for its host, who may still be adding words
    if (full && next.kind !== "draw") beginRound(next, now);
    stampTurn(next, now);
    return next;
}

/** Starts the clock of the seat now to move, where it has one. */
function startTurn(match: Match, now: number) {
    const timed =
        match.clockMs > 0 && match.phase === "playing" && !match.players[match.turn]?.computer;
    match.deadline = timed ? now + match.banks[match.turn] : null;
}

/** Banks what the seat that just moved has left. */
function stopTurn(match: Match, now: number) {
    if (match.deadline !== null) match.banks[match.turn] = Math.max(0, match.deadline - now);
    match.deadline = null;
}

/** Whether the seat to move has no time left, so its move comes too late. */
const late = (match: Match, now: number) => match.deadline !== null && now >= match.deadline;

function pass(match: Match, now: number) {
    match.turn = match.turn === 0 ? 1 : 0;
    startTurn(match, now);
}

/** Settles who plays which color for the round about to start. */
function colorRound(match: Match, rematch: boolean, random: () => number) {
    // A bigger parchis table has a color for every arm of its board
    const count =
        match.kind === "parchis" ? armsFor(match.players.length) : colorCount(match.kind);
    if (!count) return;
    const seats = match.players.length;
    const standard = match.players.map((_, seat) => {
        // White moves first, so it follows the starter, which a rematch swaps
        if (match.kind === "chess") return seat === match.starter ? 0 : 1;
        const kept = rematch ? match.colors[seat] : undefined;
        return kept ?? (match.kind === "parchis" ? colorOf(seats, seat) : seat);
    });
    match.colors = assignColors({
        wishes: match.players.map((player) => player.color),
        standard,
        count,
        draw: match.drawColors && !rematch,
        opposite: match.kind === "parchis",
        random
    });
    if (match.kind === "chess") match.starter = match.colors[1] === 0 ? 1 : 0;
}

function beginRound(
    match: Match,
    now: number,
    rematch = false,
    random: () => number = Math.random
) {
    colorRound(match, rematch, random);
    // Each player keeps as many cards as they held the round before
    const held = rematch ? (match.bingo?.cards.map((cards) => cards.length) ?? []) : [];
    match.bingo =
        match.kind === "bingo"
            ? bingo.startBingo(match.rules, match.players.length, held)
            : null;
    match.dominoes =
        match.kind === "dominoes"
            ? dominoes.startDominoes(match.rules, match.players.length)
            : null;
    match.pool = match.kind === "pool" ? pool.startPool(match.rules, random) : null;
    match.board = grid.emptyBoard(shapeOf(match.kind, match.rules));
    match.position = isBoardKind(match.kind) ? RULES[match.kind].start(match.starter, match.rules) : null;
    match.fleets = [null, null];
    match.shots = [[], []];
    match.turn = match.starter;
    match.winner = null;
    match.line = [];
    match.last = null;
    const arsenal = match.rules.weapons === false ? sea.NO_ARSENAL : sea.ARSENAL;
    match.arsenals = [arsenal, arsenal];
    match.pings = [[], []];
    match.strike = null;
    match.banks = [match.clockMs, match.clockMs];
    match.timedOut = false;
    match.timeouts = [];
    match.history = [];
    match.turnKey = null;
    match.turnDue = null;
    match.race = race.isRaceKind(match.kind)
        ? {
              ...race.RACES[match.kind].start(maxPlayers(match), match.starter, match.rules),
              colors: match.colors
          }
        : null;
    match.phase = match.kind === "sea" ? "placing" : "playing";
    match.chess = null;
    match.shed =
        match.kind === "shed"
            ? shed.startRound(match.players.length, match.starter, match.rules)
            : null;
    match.brisca =
        match.kind === "brisca" ? brisca.startDeal(match.players.length, match.starter) : null;
    match.chinchon =
        match.kind === "chinchon"
            ? chinchon.startDeal(match.players.length, match.starter, match.rules)
            : null;
    if (match.kind === "chess") {
        chess.beginChess(match);
        match.banks = [match.clockMs, match.clockMs];
    }
    const deal = [match.rules, match.players.length, match.starter] as const;
    match.memory =
        match.kind === "memory"
            ? memory.startMemory(...deal, match.seed ?? freshSeed(), now, match.level ?? null)
            : null;
    match.mines =
        match.kind === "mines" ? mines.startMines(...deal, match.seed ?? freshSeed(), now) : null;
    match.word =
        match.kind === "word"
            ? word.startWord(...deal, {
                  seed: match.seed ?? freshSeed(),
                  now,
                  locale: match.locale,
                  rematch
              })
            : null;
    match.reaction =
        match.kind === "reaction"
            ? reaction.startReaction(match.rules, match.players.length, match.seed ?? freshSeed(), now)
            : null;
    match.draw = null;
    if (match.kind === "draw") {
        for (const player of match.players) {
            player.score = 0;
            player.gain = 0;
        }
        drawn(match, draw.startDraw(match.players, match.rules, match.words, now, random));
        return;
    }
    startTurn(match, now);
    if (match.reaction) match.deadline = reaction.dueAt(match.reaction);
}

/** Puts the drawing game forward: its phase and alarm follow its state. */
function drawn(match: Match, state: draw.DrawState) {
    if (state.turn !== match.draw?.turn) for (const player of match.players) player.gain = 0;
    match.draw = state;
    match.phase = state.stage === "over" ? "over" : "playing";
    match.deadline = draw.wakeAt(state, match.rules);
}

/** A line typed in a drawing game: whether anybody may read it, and the match
 *  after it where it guessed the word. */
export function guessWord(
    match: Match,
    playerId: string,
    line: string,
    now: number
): { open: boolean; next: Match | null } {
    if (!match.draw || match.phase !== "playing") return { open: true, next: null };
    const { open, right } = draw.guess(match.draw, match.players, playerId, line, now);
    if (!right) return { open, next: null };
    const next = copy(match);
    for (const player of next.players) {
        const points = right.points[player.id] ?? 0;
        player.score += points;
        player.gain += points;
    }
    drawn(next, right.state);
    return { open, next };
}

/** The clock and ending a chess match is played with. */
const TURNS: chess.Turns = { stop: stopTurn, start: startTurn, finish };

function ask(match: Match, index: number, now: number, random: () => number) {
    if (match.trivia) {
        const question = trivia.draw(match, random);
        match.quiz = {
            title: "",
            questions: [...match.quiz!.questions.slice(0, index), question]
        };
        trivia.chooseEligible(match, index);
    }
    match.index = index;
    match.phase = "question";
    match.answering = 0;
    for (const player of match.players) {
        player.choice = null;
        player.gain = 0;
    }
    // In turns mode the clock starts when the player says they are ready
    match.askedAt = now;
    match.steppedAt = now;
    match.deadline = null;
    if (!match.turns) openAnswers(match, now);
}

/** Starts the question's time, after the wheel where this is its first showing. */
function openAnswers(match: Match, now: number) {
    match.askedAt = now + (match.trivia && match.answering === 0 ? SPIN_MS : 0);
    const seconds = match.quiz?.questions[match.index]?.seconds ?? 0;
    match.deadline = match.askedAt + seconds * 1000;
}

function reveal(match: Match, now: number) {
    if (match.trivia)
        trivia.settle(match, match.quiz?.questions[match.index]?.correct ?? []);
    match.phase = "reveal";
    match.steppedAt = now;
    match.deadline = null;
}

/** Ends the turn of whoever is answering on a shared device. */
function passTurn(match: Match, now: number) {
    match.deadline = null;
    match.answering += 1;
    if (match.answering >= (match.trivia?.eligible.length ?? match.players.length))
        reveal(match, now);
}

/** Closes a question, or ends a board game, whose time ran out; null where
 *  nothing is due. */
export function tick(
    match: Match,
    now: number,
    random: () => number = Math.random
): Match | null {
    if (match.deadline === null || now < match.deadline) return null;
    if (match.phase !== "question" && match.phase !== "playing") return null;
    if (match.reaction) {
        const state = reaction.expire(match.reaction, now);
        const expired = state && puzzled(match, { reaction: state });
        // The next player's turn starts here, so its time does too
        if (expired) stampTurn(expired, now);
        return expired;
    }
    if (match.bingo) {
        const state = bingo.expireBingo(match.bingo, match.rules, now);
        return state && puzzled(match, { bingo: state });
    }
    const next = copy(match);
    if (next.draw) {
        const state = draw.tickDraw(next.draw, next.players, next.rules, next.words, now, random);
        if (!state) return null;
        drawn(next, state);
        return next;
    }
    if (next.phase === "playing") {
        stopTurn(next, now);
        next.timedOut = true;
        if (next.kind === "chess") chess.chessTimeout(next, TURNS);
        else finish(next, next.turn === 0 ? 1 : 0, []);
    } else if (next.turns) passTurn(next, now);
    else reveal(next, now);
    return next;
}

function answer(match: Match, playerId: string, choice: number, now: number): Match | null {
    const question = match.quiz?.questions[match.index];
    if (match.phase !== "question" || !question || match.deadline === null) return null;
    if (now > match.deadline || choice >= question.options.length) return null;
    // Not before the wheel stops, nor once a teammate answered for the side
    if (match.trivia && (now < match.askedAt || !trivia.mayAnswer(match, playerId))) return null;
    const next = copy(match);
    const player = next.players.find((each) => each.id === playerId);
    if (!player || player.choice !== null) return null;
    const holder = next.trivia
        ? next.trivia.eligible[next.answering]
        : next.players[next.answering]?.id;
    if (next.turns && holder !== playerId) return null;
    player.choice = choice;
    player.gain = quizPoints(
        question.correct.includes(choice),
        now - next.askedAt,
        question.seconds * 1000,
        next.rules.speedBonus !== false
    );
    // The wheel scores a side as the question closes
    if (next.trivia) next.trivia.order = [...next.trivia.order, playerId];
    else player.score += player.gain;
    if (next.turns) passTurn(next, now);
    else if (everyoneAnswered(next)) reveal(next, now);
    return next;
}

const everyoneAnswered = (match: Match) =>
    match.trivia
        ? trivia.allAnswered(match)
        : match.players.every((each) => each.choice !== null);

function finish(match: Match, winner: grid.Seat | "draw", line: number[]) {
    match.phase = "over";
    match.winner = winner;
    match.line = line;
    match.deadline = null;
    const player = winner === "draw" ? undefined : match.players[winner];
    if (player) player.score += 1;
}

/** A move of a board classic. A position is never changed in place. */
function advance(match: Match, seat: grid.Seat, move: number, now: number): Match | null {
    if (!isBoardKind(match.kind) || !match.position) return null;
    if (match.phase !== "playing" || match.turn !== seat || late(match, now)) return null;
    const position = playMove(match.kind, match.position, move);
    if (!position) return null;
    const next = copy(match);
    next.position = position;
    next.last = move;
    // Banked before the turn moves on; the same player may be given another one
    stopTurn(next, now);
    if (position.winner !== null) finish(next, position.winner, [...position.line]);
    else {
        next.turn = position.turn;
        startTurn(next, now);
    }
    return next;
}

function play(
    match: Match,
    seat: grid.Seat,
    action: Extract<Action, { type: "move" }>,
    now: number
): Match | null {
    const { move } = action;
    if (match.kind === "chess") {
        if (late(match, now)) return null;
        const next = copy(match);
        return chess.chessMove(next, seat, action, now, TURNS) ? next : null;
    }
    if (isBoardKind(match.kind)) return advance(match, seat, move, now);
    if (match.kind !== "three" && match.kind !== "four") return null;
    if (match.phase !== "playing" || match.turn !== seat || late(match, now)) return null;
    const shape = shapeOf(match.kind, match.rules);
    const played = grid.playGrid(match.board, shape, seat, move);
    if (!played) return null;
    const next = copy(match);
    next.board = played.board;
    next.last = played.cell;
    stopTurn(next, now);
    if (played.winner !== null) finish(next, played.winner, played.line);
    else pass(next, now);
    return next;
}

function place(match: Match, seat: grid.Seat, ships: sea.Ship[], now: number): Match | null {
    if (match.kind !== "sea" || match.phase !== "placing" || match.fleets[seat]) return null;
    if (!sea.validFleet(ships, match.rules)) return null;
    const next = copy(match);
    next.fleets[seat] = ships;
    if (next.fleets[0] && next.fleets[1]) {
        next.phase = "playing";
        startTurn(next, now);
    }
    return next;
}

function shoot(
    match: Match,
    seat: grid.Seat,
    action: Extract<Action, { type: "shoot" }>,
    now: number,
    random: () => number
): Match | null {
    if (match.kind !== "sea" || match.phase !== "playing" || match.turn !== seat) return null;
    const other: grid.Seat = seat === 0 ? 1 : 0;
    const fleet = match.fleets[other];
    if (!fleet || late(match, now)) return null;
    const { cell, weapon = "shot", horizontal = true } = action;
    const fired = new Set(match.shots[seat]);
    const before = sea.seaReport(fleet, match.shots[seat]);
    if (weapon !== "shot" && match.arsenals[seat][weapon] < 1) return null;
    if (weapon === "bomb" && before.sunk.length < sea.BOMB_AFTER_SINKS) return null;
    const next = copy(match);
    const strike = { seq: (match.strike?.seq ?? 0) + 1, by: seat, weapon, cell, horizontal };
    if (weapon === "sonar") {
        const scanned = sea.area(cell, 1);
        const occupied = new Set(fleet.flatMap((ship) => sea.shipCells(ship) ?? []));
        const found = scanned.some((each) => occupied.has(each) && !fired.has(each));
        next.pings[seat].push({ cell, found });
        next.strike = { ...strike, cells: scanned, hit: false, sank: false };
    } else {
        const cells = sea.volley(weapon, cell, horizontal, fleet, fired, random);
        if (!cells.length) return null;
        next.shots[seat].push(...cells);
        const after = sea.seaReport(fleet, next.shots[seat]);
        const struck = new Set(cells);
        next.strike = {
            ...strike,
            cells,
            hit: after.shots.some((each) => each.hit && struck.has(each.cell)),
            sank: after.sunk.length > before.sunk.length
        };
    }
    if (weapon !== "shot")
        next.arsenals[seat] = {
            ...next.arsenals[seat],
            [weapon]: next.arsenals[seat][weapon] - 1
        };
    next.last = cell;
    stopTurn(next, now);
    if (sea.seaReport(fleet, next.shots[seat]).allSunk) finish(next, seat, []);
    else if (match.rules.hitAgain === true && next.strike?.hit) startTurn(next, now);
    else pass(next, now);
    return next;
}

/** A throw of the dice, or a pawn moved, by the seat to play. */
function advanceRace(
    match: Match,
    seat: number,
    move: number | null,
    random: () => number
): Match | null {
    if (!race.isRaceKind(match.kind) || !match.race) return null;
    if (match.phase !== "playing" || match.race.turn !== seat) return null;
    const state =
        move === null
            ? race.throwDice(match.kind, match.race, match.rules, random)
            : race.playRace(match.kind, match.race, match.rules, move);
    if (!state) return null;
    const next = copy(match);
    next.race = state;
    if (state.winner !== null) {
        next.phase = "over";
        for (const each of state.winners ?? [state.winner]) {
            const player = next.players[each];
            if (player) player.score += 1;
        }
    }
    return next;
}

/** The card game after a seat's move, and who has won it if it is over; null
 *  where the move is refused. No winners at all is a drawn game. */
function tableAfter(match: Match, seat: number, action: Extract<Action, { type: "card" }>) {
    const { rules } = match;
    if (match.shed) {
        if (action.do === "play" && action.card === undefined) return null;
        const state = shed.act(match.shed, seat, action as shed.CardAction, rules);
        return state && { state: { shed: state }, winners: state.winner === null ? null : [state.winner] };
    }
    if (match.brisca) {
        const state = brisca.actBrisca(match.brisca, seat, action, rules);
        const winners = state && state.winner !== null ? (state.winners ?? []) : null;
        return state && { state: { brisca: state }, winners };
    }
    if (match.chinchon) {
        const state = chinchon.actChinchon(match.chinchon, seat, action, rules);
        const winners = state && state.winner !== null ? [state.winner] : null;
        return state && { state: { chinchon: state }, winners };
    }
    return null;
}

/** What a player does at the card table. */
function playCard(
    match: Match,
    seat: number,
    action: Extract<Action, { type: "card" }>
): Match | null {
    if (!isCardKind(match.kind) || match.phase !== "playing" || seat < 0) return null;
    const after = tableAfter(match, seat, action);
    if (!after) return null;
    const next: Match = { ...copy(match), ...after.state };
    if (after.winners) {
        next.phase = "over";
        for (const each of after.winners) {
            const player = next.players[each];
            if (player) player.score += 1;
        }
    }
    return next;
}

/** The match after a puzzle's rules took a move, ended where they say so; null
 *  where they refused it. */
function puzzled(
    match: Match,
    state: {
        memory?: memory.MemoryState | null;
        mines?: mines.MinesState | null;
        word?: word.WordState | null;
        reaction?: reaction.ReactionState | null;
        bingo?: bingo.BingoState | null;
        dominoes?: dominoes.DominoesState | null;
    }
): Match | null {
    const played =
        state.memory ?? state.mines ?? state.word ?? state.reaction ?? state.bingo ?? state.dominoes;
    if (!played) return null;
    const next = copy(match);
    if (state.memory) next.memory = state.memory;
    else if (state.mines) next.mines = state.mines;
    else if (state.word) next.word = state.word;
    else if (state.dominoes) next.dominoes = state.dominoes;
    else if (state.reaction) {
        next.reaction = state.reaction;
        next.deadline = reaction.dueAt(next.reaction);
    } else {
        next.bingo = state.bingo!;
        // The match's own clock is what draws the next ball
        next.deadline = next.bingo.due;
    }
    if (played.winners) {
        next.phase = "over";
        // A win shared around the table counts for each who shares it
        for (const seat of played.winners) {
            const player = next.players[seat];
            if (player) player.score += 1;
        }
    }
    return next;
}

/** Frees a player's seat. A board game goes back to waiting for its second. */
function unseat(match: Match, playerId: string, now: number): Match | null {
    const next = copy(match);
    next.players = next.players.filter((player) => player.id !== playerId);
    if (next.players.length === match.players.length) return null;
    // A drawing game goes on while two are left to play it
    const state = next.draw;
    if (state && next.phase === "playing" && next.players.length >= 2) {
        const { players, rules, words } = next;
        if (state.drawer === playerId)
            drawn(next, draw.nextTurn(state, players, rules, words, now, Math.random));
        else if (state.stage === "drawing" && draw.allGuessed(state, players))
            drawn(next, draw.reveal(state, now));
        return next;
    }
    // A bingo goes on without whoever left, while somebody still holds cards
    if (next.bingo && match.phase === "playing" && next.players.length) {
        const gone = match.players.findIndex((player) => player.id === playerId);
        next.bingo = bingo.dropSeat(next.bingo, gone);
        next.colors = next.colors.filter((_, seat) => seat !== gone);
    } else if (!isAsking(next.kind)) {
        next.phase = "lobby";
        next.draw = null;
        next.bingo = null;
        next.dominoes = null;
        next.race = null;
        next.shed = null;
        next.brisca = null;
        next.chinchon = null;
        next.memory = null;
        next.mines = null;
        next.word = null;
        next.reaction = null;
        next.pool = null;
        next.winner = null;
        next.deadline = null;
        next.timedOut = false;
    } else {
        if (next.trivia) trivia.unseatSide(next, playerId);
        if (next.phase === "question" && everyoneAnswered(next)) reveal(next, now);
    }
    return next;
}

/** A duel's forfeit for a player who did not come back: between two the other
 *  wins, and at a fuller table a computer plays the seat out. Null where no game
 *  is on. */
export function forfeitSeat(match: Match, playerId: string, now: number): Match | null {
    const seat = match.players.findIndex((player) => player.id === playerId);
    if (seat < 0 || match.players[seat]!.computer) return null;
    if (match.phase !== "playing" && match.phase !== "placing") return null;
    const next = copy(match);
    resignSeat(next, seat);
    if (next.chess && next.phase === "over")
        next.chess = { ...next.chess, offer: null, reason: "resign" };
    stampTurn(next, now);
    return next;
}

/** A drawing game does not wait for a drawer who dropped: the next turn starts.
 *  Null where `playerId` is not drawing. */
export function skipDrawer(match: Match, playerId: string, now: number): Match | null {
    if (match.phase !== "playing" || match.draw?.drawer !== playerId) return null;
    const next = copy(match);
    const { draw: state, players, rules, words } = next;
    drawn(next, draw.nextTurn(state!, players, rules, words, now, Math.random));
    return next;
}

/** The actions that are a player playing their turn. */
const PLAYS: ReadonlySet<Action["type"]> = new Set([
    "roll",
    "move",
    "card",
    "domino",
    "shoot",
    "pool",
    "flip",
    "power",
    "dig",
    "guess",
    "arm",
    "tap"
]);

/** The match after `actor` does `action`, or null where they may not. */
export function act(
    match: Match,
    actor: Actor,
    action: Action,
    now: number,
    random: () => number = Math.random
): Match | null {
    const next = acted(match, actor, action, now, random);
    if (!next) return null;
    // Somebody who plays is there: their missed turns stop counting
    const seat = match.players.findIndex((player) => player.id === actor.playerId);
    if (PLAYS.has(action.type) && next.timeouts[seat]) {
        const timeouts = [...next.timeouts];
        timeouts[seat] = 0;
        next.timeouts = timeouts;
    }
    stampTurn(next, now);
    next.history = record(match, next, action);
    return next;
}

function acted(
    match: Match,
    actor: Actor,
    action: Action,
    now: number,
    random: () => number = Math.random
): Match | null {
    const index = match.players.findIndex((player) => player.id === actor.playerId);
    const seat = index === 0 || index === 1 ? (index as grid.Seat) : null;
    switch (action.type) {
        case "start": {
            if (!actor.host || match.phase !== "lobby") return null;
            if (match.kind === "draw") {
                if (match.players.length < 2 || !draw.enoughWords(match.rules, match.words))
                    return null;
                const opened = copy(match);
                beginRound(opened, now, false, random);
                return opened;
            }
            // A table may be dealt before every chair is taken
            const fewest = fewestToStart(match.kind);
            if (fewest) {
                if (match.players.length < fewest) return null;
                const dealt = copy(match);
                // A game short of its seats is played for those here: no chair has to
                // be filled with a computer
                if (dealt.players.length < maxPlayers(dealt)) {
                    const rules = seatedFor(dealt.kind, dealt.rules, dealt.players.length);
                    if (!rules) return null;
                    dealt.rules = rules;
                }
                beginRound(dealt, now);
                return dealt;
            }
            if (!isAsking(match.kind)) return null;
            if (!match.quiz || match.players.length === 0) return null;
            const next = copy(match);
            if (next.trivia && !trivia.formSides(next)) return null;
            ask(next, 0, now, random);
            return next;
        }
        case "next": {
            if (!actor.host || !match.quiz) return null;
            if (match.phase !== action.phase || match.index !== action.index) return null;
            if (now - match.steppedAt < MIN_STEP_MS) return null;
            const next = copy(match);
            // During a question the host skips the rest of its time
            if (match.phase === "question") reveal(next, now);
            else if (next.trivia) {
                if (trivia.finished(next)) next.phase = "over";
                else {
                    trivia.passWheel(next);
                    ask(next, match.index + 1, now, random);
                }
            } else if (match.index + 1 < match.quiz.questions.length)
                ask(next, match.index + 1, now, random);
            else next.phase = "over";
            return next;
        }
        case "ready": {
            if (!match.turns || match.phase !== "question" || match.deadline !== null) return null;
            const next = copy(match);
            openAnswers(next, now);
            return next;
        }
        case "rematch": {
            if (match.phase !== "over") return null;
            // Either player may ask for another board; only the host restarts a quiz
            if (!actor.host && (isAsking(match.kind) || index < 0)) return null;
            const next = copy(match);
            if (isAsking(next.kind)) {
                for (const player of next.players) player.score = 0;
                if (next.trivia && !trivia.formSides(next)) return null;
                ask(next, 0, now, random);
            } else if (
                next.players.length === maxPlayers(next) ||
                (fewestToStart(next.kind) > 0 && next.players.length >= fewestToStart(next.kind))
            ) {
                next.starter = next.starter === 0 ? 1 : 0;
                beginRound(next, now, true, random);
            } else return null;
            return next;
        }
        case "kick":
            if (!actor.host || action.playerId === actor.playerId) return null;
            return unseat(match, action.playerId, now);
        case "leave":
            // The host ends the match instead
            return actor.host || !actor.playerId ? null : unseat(match, actor.playerId, now);
        case "color": {
            const count = colorCount(match.kind);
            if (!count || index < 0 || (match.phase !== "lobby" && match.phase !== "over"))
                return null;
            const { color } = action;
            // Whoever holds a color keeps it until they let it go
            const held = (player: Player, seat: number) => seat !== index && player.color === color;
            if (typeof color === "number" && (color >= count || match.players.some(held)))
                return null;
            const next = copy(match);
            next.players[index]!.color = color;
            return next;
        }
        case "resign": {
            if (!canResign(match) || index < 0 || match.players[index]!.computer) return null;
            const next = copy(match);
            resignSeat(next, index);
            return next;
        }
        case "language": {
            // A quiz's questions are swapped by the server, which holds them
            if (!actor.host || match.kind !== "word") return null;
            if (match.phase !== "lobby" && match.phase !== "over") return null;
            const next = copy(match);
            next.rules = { ...match.rules, language: action.language };
            return next;
        }
        case "answer":
            return actor.playerId ? answer(match, actor.playerId, action.choice, now) : null;
        case "card":
            return playCard(match, index, action);
        case "roll":
            return index < 0 ? null : advanceRace(match, index, null, random);
        case "move":
            if (race.isRaceKind(match.kind))
                return index < 0 ? null : advanceRace(match, index, action.move, random);
            return seat === null ? null : play(match, seat, action, now);
        case "chess": {
            if (seat === null || match.kind !== "chess" || late(match, now)) return null;
            const next = copy(match);
            return chess.chessAction(next, seat, action.do, now, TURNS) ? next : null;
        }
        case "rules": {
            // A quiz's questions were picked when it was opened
            if (!actor.host || isAsking(match.kind)) return null;
            if (match.phase !== "lobby" && match.phase !== "over") return null;
            const rules =
                match.kind === "chess"
                    ? parseChessRules(action.rules)
                    : parseRules(match.kind, action.rules);
            if (!rules) return null;
            const next = copy(match);
            next.rules = rules;
            // Nobody already seated is left without a chair
            return next.players.length > maxPlayers(next) ? null : next;
        }
        case "flip":
            if (match.phase !== "playing" || !match.memory) return null;
            return puzzled(match, {
                memory: memory.flipCard(match.memory, index, action.card, now, random)
            });
        case "power": {
            if (match.phase !== "playing" || !match.memory) return null;
            const { power, card } = action;
            return puzzled(match, {
                memory: memory.spendPower(match.memory, index, power, card, now, random)
            });
        }
        case "dig":
            if (match.phase !== "playing" || !match.mines) return null;
            return puzzled(match, {
                mines: mines.digMines(match.mines, index, action.cell, action.do, now)
            });
        case "guess": {
            if (match.phase !== "playing" || !match.word) return null;
            return puzzled(match, { word: word.makeGuess(match.word, index, action.word) });
        }
        case "arm":
            if (match.phase !== "playing" || !match.reaction) return null;
            return puzzled(match, { reaction: reaction.arm(match.reaction, index, now) });
        case "tap": {
            if (match.phase !== "playing" || !match.reaction) return null;
            const { round, ms } = action;
            return puzzled(match, {
                reaction: reaction.tap(match.reaction, index, round, ms, now)
            });
        }
        case "bingo": {
            if (match.phase !== "playing" || !match.bingo) return null;
            // On one shared device the host presses for whoever owns the cards
            const chair = match.turns && actor.host ? (action.seat ?? index) : index;
            return puzzled(match, {
                bingo: bingo.actBingo(
                    match.bingo,
                    chair < 0 ? null : chair,
                    actor.host,
                    action,
                    match.rules,
                    now
                )
            });
        }
        case "domino":
            if (match.phase !== "playing" || !match.dominoes) return null;
            return puzzled(match, {
                dominoes: dominoes.actDominoes(match.dominoes, index, action, match.rules)
            });
        case "pool": {
            // Any of four may sit here; the side is the seat's parity
            const shooter: number = match.turn;
            if (match.phase !== "playing" || !match.pool || shooter !== index) return null;
            const side = (shooter % 2) as pool.Seat;
            const played = pool.playShot(match.pool, side, action, match.rules);
            if (!played) return null;
            const next = copy(match);
            next.pool = played.state;
            if (played.winner !== null) {
                const winners = next.players
                    .map((_, at) => at)
                    .filter((at) => at % 2 === played.winner);
                next.pool = { ...played.state, winners };
                finish(next, played.winner, []);
                for (const at of winners.slice(1)) next.players[at]!.score += 1;
            } else
                next.turn = pool.nextShooter(
                    shooter,
                    played.turn === side,
                    next.players.length
                ) as grid.Seat;
            return next;
        }
        case "place":
            return seat === null ? null : place(match, seat, action.ships, now);
        case "shoot":
            return seat === null ? null : shoot(match, seat, action, now, random);
        case "clock": {
            // Set between games only: a running clock is never changed under anyone
            // The race games are not played on a clock, and a chess clock is one
            // of its rules, with an increment
            if (!actor.host || isAsking(match.kind) || match.kind === "chess") return null;
            if (match.kind === "draw") return null;
            if (race.isRaceKind(match.kind) || isCardKind(match.kind) || isPuzzleKind(match.kind))
                return null;
            if (isTableKind(match.kind)) return null;
            // A shot is watched for as long as the balls roll, so pool has no clock
            if (match.kind === "pool") return null;
            if (match.phase !== "lobby" && match.phase !== "over") return null;
            const next = copy(match);
            next.clockMs = action.minutes * 60_000;
            return next;
        }
        case "pick": {
            const state = match.draw;
            if (!state || state.drawer !== actor.playerId) return null;
            const picked = draw.pickWord(state, action.choice, match.rules, now, random);
            if (!picked) return null;
            const next = copy(match);
            drawn(next, picked);
            return next;
        }
        case "ink": {
            const state = match.draw;
            if (!state || state.drawer !== actor.playerId || match.phase !== "playing") return null;
            const inked = draw.drawInk(state, action.turn, action.change);
            // The alarm stays as it was: nothing but the canvas moved
            return inked && { ...match, draw: inked };
        }
        case "words": {
            if (!actor.host || match.kind !== "draw") return null;
            // Before the first turn only, so a game never runs out of words
            if (match.phase !== "lobby") return null;
            const next = copy(match);
            next.words = [...new Set(action.words)];
            return next;
        }
        case "chat":
        case "react":
            // Talk is no part of the game: the server passes it on (match-store)
            return null;
        case "computer":
            // A seat for the computer is the server's to give (match-store)
            return null;
    }
}

export interface PublicPlayer {
    readonly id: string;
    readonly name: string;
    readonly score: number;
    readonly computer: boolean;
    readonly color?: ColorWish;
    /** The account a signed-in player plays with, for their picture. */
    readonly account?: string;
    /** Set while their screen is gone: the time left on their seat, and whether
     *  a computer is playing it meanwhile. */
    readonly away?: { readonly leftMs: number; readonly standIn: boolean };
}

export interface QuestionView {
    readonly index: number;
    readonly total: number;
    readonly text: string;
    readonly options: readonly string[];
    readonly image: string | null;
    readonly seconds: number;
    readonly remainingMs: number | null;
    readonly answered: number;
    /** Only once the question is closed. */
    readonly correct: readonly number[] | null;
    readonly counts: readonly number[] | null;
}

export interface SeaSide {
    readonly ready: boolean;
    /** Its ships, to their owner, and to everyone once the game is over. */
    readonly ships: readonly sea.Ship[] | null;
    /** What the other side has fired at this one. */
    readonly shots: readonly sea.Shot[];
    readonly sunk: readonly (readonly number[])[];
    /** Which ship of its fleet each of `sunk` is. */
    readonly sunkIds: readonly number[];
    /** The specials this side's player still holds. */
    readonly arsenal: sea.Arsenal;
    /** The sonar scans made of this side, to the one who made them. */
    readonly pings: readonly Ping[];
}

export interface Clock {
    /** Each player's time for the game. */
    readonly totalMs: number;
    readonly remainingMs: readonly [number, number];
    /** The seat whose time is running. */
    readonly running: grid.Seat | null;
}

export interface MatchView {
    readonly kind: PartyKind;
    readonly rules: HouseRules;
    readonly chess: ChessState | null;
    /** Each seat's color; empty until a round starts. */
    readonly colors: readonly number[];
    readonly phase: Phase;
    readonly turns: boolean;
    readonly title: string | null;
    /** Everyone, to the host and in a board game. In a quiz the others are sent
     *  the first few and themselves: a full list to every phone on every change
     *  grows with the square of the room. */
    readonly players: readonly PublicPlayer[];
    readonly playerCount: number;
    readonly you: {
        readonly host: boolean;
        readonly playerId: string | null;
        readonly seat: grid.Seat | null;
        readonly choice: number | null;
        readonly gain: number;
        /** Its place once a question closes, from 1. */
        readonly place: number | null;
    };
    readonly question: QuestionView | null;
    readonly answering: number;
    readonly board: readonly grid.Cell[];
    readonly position: Position | null;
    readonly race: RaceState | null;
    readonly shed: shed.ShedView | null;
    readonly brisca: brisca.BriscaView | null;
    readonly chinchon: chinchon.ChinchonView | null;
    readonly memory: memory.MemoryView | null;
    readonly mines: mines.MinesView | null;
    readonly word: word.WordView | null;
    readonly reaction: reaction.ReactionView | null;
    readonly draw: draw.DrawView | null;
    readonly bingo: bingo.BingoView | null;
    readonly dominoes: dominoes.DominoesView | null;
    /** Nothing of a pool table is hidden. */
    readonly pool: pool.PoolState | null;
    /** How many may play. */
    readonly seats: number;
    readonly sides: readonly [SeaSide, SeaSide] | null;
    readonly turn: grid.Seat;
    readonly winner: grid.Seat | "draw" | null;
    readonly line: readonly number[];
    readonly last: number | null;
    readonly strike: Strike | null;
    /** Null where the game has no clock. */
    readonly clock: Clock | null;
    readonly timedOut: boolean;
    /** The places taken so far, first first, where all of them are played for. */
    readonly ranking: readonly number[] | null;
    readonly history: readonly HistoryEntry[];
    /** The words' or questions' language, or null where there is none to pick. */
    readonly language: "auto" | "en" | "es" | null;
    /** What is left of the running turn's timer, or null where none runs. */
    readonly turnLeftMs: number | null;
    /** Null but on the trivia wheel, once it starts. */
    readonly trivia: trivia.TriviaView | null;
}

function questionView(match: Match, now: number): QuestionView | null {
    const question = match.quiz?.questions[match.index];
    if (!question || (match.phase !== "question" && match.phase !== "reveal")) return null;
    // A shared device waits to show the question until its player is ready
    const hidden = match.turns && match.phase === "question" && match.deadline === null;
    const closed = match.phase === "reveal";
    return {
        index: match.index,
        total: match.trivia ? Number(match.rules.rounds) : match.quiz!.questions.length,
        text: hidden ? "" : question.text,
        options: hidden ? [] : question.options,
        image: hidden ? null : question.image,
        seconds: question.seconds,
        remainingMs:
            match.deadline === null
                ? null
                : Math.min(question.seconds * 1000, Math.max(0, match.deadline - now)),
        answered: match.players.filter((player) => player.choice !== null).length,
        correct: closed ? question.correct : null,
        counts: closed
            ? question.options.map(
                  (_, choice) => match.players.filter((each) => each.choice === choice).length
              )
            : null
    };
}

function seaSide(match: Match, seat: grid.Seat, viewer: grid.Seat | null): SeaSide {
    const fleet = match.fleets[seat];
    const report = fleet ? sea.seaReport(fleet, match.shots[seat === 0 ? 1 : 0]) : null;
    const attacker: grid.Seat = seat === 0 ? 1 : 0;
    return {
        ready: fleet !== null,
        ships: viewer === seat || match.phase === "over" ? fleet : null,
        shots: report?.shots ?? [],
        sunk: report?.sunk ?? [],
        sunkIds: report?.sunkIds ?? [],
        arsenal: match.arsenals[seat],
        pings: viewer === attacker || match.phase === "over" ? match.pings[attacker] : []
    };
}

function clockView(match: Match, now: number): Clock | null {
    if (isAsking(match.kind) || !match.clockMs) return null;
    const running = match.phase === "playing" && match.deadline !== null ? match.turn : null;
    const left = (seat: grid.Seat) => {
        if (running === seat) return Math.max(0, match.deadline! - now);
        // No round yet: everyone still has all of it
        return match.phase === "lobby" ? match.clockMs : match.banks[seat];
    };
    return { totalMs: match.clockMs, remainingMs: [left(0), left(1)], running };
}

const ranked = (players: readonly Player[]) => [...players].sort((a, b) => b.score - a.score);

/** The players `actor` is sent, see `MatchView.players`. */
function listed(match: Match, actor: Actor, me: Player | undefined): readonly Player[] {
    if (!isAsking(match.kind) || actor.host) return match.players;
    if (match.phase === "question") return me ? [me] : [];
    const all = match.phase === "lobby" ? match.players : ranked(match.players);
    const first = all.slice(0, STANDINGS);
    return !me || first.includes(me) ? first : [...first, me];
}

/** What `actor` may see: no right answer before a question closes, and no ship
 *  but their own before the game ends. */
export function viewFor(match: Match, actor: Actor, now: number): MatchView {
    const index = match.players.findIndex((player) => player.id === actor.playerId);
    const me = match.players[index];
    const seat =
        !isAsking(match.kind) && match.kind !== "draw" && (index === 0 || index === 1)
            ? (index as grid.Seat)
            : null;
    // A puzzle seats up to four, so its seat is not one of a board game's two
    const chair = index < 0 ? null : index;
    // So does a pool table, whose screen reads the seat like a board game's
    const held = match.kind === "pool" ? (chair as grid.Seat | null) : seat;
    // A question's points are not known until it closes
    const open = match.phase === "question";
    const placed = me && (match.phase === "reveal" || match.phase === "over");
    return {
        kind: match.kind,
        rules: match.rules,
        chess: match.chess,
        colors: match.colors,
        phase: match.phase,
        turns: match.turns,
        title: match.quiz?.title || null,
        players: listed(match, actor, me).map(({ id, name, score, gain, computer, color }) => ({
            ...(color === undefined ? {} : { color }),
            id,
            name,
            score: open && !match.trivia ? score - gain : score,
            computer
        })),
        playerCount: match.players.length,
        you: {
            host: actor.host,
            playerId: me?.id ?? null,
            seat: held,
            choice: me?.choice ?? null,
            gain: open ? 0 : (me?.gain ?? 0),
            place: placed ? ranked(match.players).indexOf(me) + 1 : null
        },
        question: questionView(match, now),
        answering: match.answering,
        board: match.board,
        position: match.position,
        race: match.race,
        shed: match.shed && shed.shedView(match.shed, chair, match.rules),
        brisca: match.brisca && brisca.briscaView(match.brisca, chair, match.rules),
        chinchon: match.chinchon && chinchon.chinchonView(match.chinchon, chair, match.rules),
        memory: match.memory ? memory.memoryView(match.memory, chair, now) : null,
        mines: match.mines ? mines.minesView(match.mines, chair, now) : null,
        word: match.word ? word.wordView(match.word, chair) : null,
        reaction: match.reaction ? reaction.reactionView(match.reaction, now) : null,
        draw:
            match.kind === "draw"
                ? draw.drawView(match.draw, actor, match.rules, match.words, now)
                : null,
        bingo: match.bingo && bingo.bingoView(match.bingo, match.rules),
        dominoes: match.dominoes && dominoes.dominoesView(match.dominoes, chair, match.rules),
        pool: match.pool,
        seats: maxPlayers(match),
        sides: match.kind === "sea" ? [seaSide(match, 0, seat), seaSide(match, 1, seat)] : null,
        turn: match.turn,
        winner: match.winner,
        line: match.line,
        last: match.last,
        strike: match.strike,
        clock: clockView(match, now),
        timedOut: match.timedOut,
        history: match.history,
        language:
            match.kind === "word"
                ? (match.rules.language as "auto" | "en" | "es")
                : match.contentLanguage,
        ranking: match.race?.finished ?? match.shed?.finished ?? match.chinchon?.finished ?? match.chinchon?.placed ?? null,
        turnLeftMs: match.turnDue === null ? null : Math.max(0, match.turnDue - now),
        trivia:
            match.trivia && match.phase !== "lobby"
                ? trivia.triviaView(match, actor, now, STANDINGS)
                : null
    };
}
