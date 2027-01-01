/**
 * The guided tutorial of every party game, as data: each step is a position set
 * up through the real engine, the move the learner is asked to play and where
 * on screen to press. The learner is always the first seat.
 */

import * as sea from "./rules/sea";
import * as engine from "./engine";
import { startBingo } from "./bingo/rules";
import { TILES, startDominoes } from "./dominoes/rules";
import { POOL_TUTORIAL } from "./pool/tutorial";
import { mancala } from "./boards/mancala";
import { encodeMove } from "./race/types";
import { freshRace, HOME } from "./race/track";
import { freshPosition } from "./boards/types";
import { CARD_TUTORIAL } from "./shed/tutorial";
import { BRISCA_TUTORIAL } from "./brisca/tutorial";
import { CHINCHON_TUTORIAL } from "./chinchon/tutorial";
import { SPIN_MS } from "./trivia/options";
import type { BankQuestion } from "./trivia/play";
import type { Action, PartyKind, Quiz } from "./schema";
import type { HouseRules } from "./rules/options";
import { defaultRules } from "./house-rules";

export const LEARNER = { host: true, playerId: "0" } as const;
const RIVAL = { host: false, playerId: "1" } as const;

/** What a step needs to word itself: player names and the quiz question. */
export interface TutorialText {
    readonly you: string;
    readonly rival: string;
    readonly quiz: Quiz;
    /** The reader's language, for a game whose letters follow it. */
    readonly locale?: string;
}

export interface TutorialStep {
    /** Its key in the messages: `party.tutorial.steps.<kind>.<id>`. */
    readonly id: string;
    readonly setup: (text: TutorialText, now: number) => engine.Match;
    /** The move asked for. Placing a fleet accepts any fleet. */
    readonly move: Action;
    /** What to press, in order: the first one not pressed yet is pointed at. */
    readonly targets: readonly string[];
    /** The faces the dice show when the move asked for is a throw. */
    readonly faces?: readonly number[];
}

/** A random source that throws `faces`, one die after another. */
export function loaded(faces: readonly number[]): () => number {
    let die = 0;
    return () => (faces[die++]! - 0.5) / 6;
}

/** The tutorial's question as the only slice of a trivia wheel. */
const wheelOf = (quiz: Quiz): BankQuestion[] =>
    quiz.questions.map((question, index) => ({
        id: `tutorial-${index}`,
        category: "geography",
        level: 0,
        text: question.text,
        options: question.options,
        correct: question.correct,
        note: null,
        image: null
    }));

/** Leaves the options in the order they are written. */
const inOrder = () => 0.999999;

/** The wheel spun and stopped, its question open. */
const spun = (text: TutorialText, at: number) =>
    engine.act(seated("trivia", text, at), LEARNER, { type: "start" }, at - SPIN_MS, inOrder)!;

/** A drawing game just started, the learner to draw. */
const drawing = (text: TutorialText, now: number) =>
    engine.act(seated("draw", text, now), LEARNER, { type: "start" }, now, inOrder)!;

function seated(
    kind: PartyKind,
    text: TutorialText,
    now: number,
    rules?: HouseRules
): engine.Match {
    // Parchis seats four by default; a tutorial has the learner and one rival
    const given =
        rules ?? (kind === "parchis" ? { ...defaultRules(kind), players: "2" } : undefined);
    let match = engine.createMatch(kind, {
        quiz: kind === "quiz" ? text.quiz : null,
        bank: kind === "trivia" ? wheelOf(text.quiz) : undefined,
        rules: given,
        seed: "tutorial",
        locale: text.locale
    });
    const alone = engine.isAsking(kind) || rules?.players === 1;
    const names = alone ? [text.you] : [text.you, text.rival];
    for (const [index, name] of names.entries())
        match = engine.joinMatch(match, { id: String(index), name }, now) ?? match;
    return match;
}

/** `match` after each action, by whoever's turn it then is. */
function played(match: engine.Match, actions: readonly Action[], now: number): engine.Match {
    return actions.reduce((current, action) => {
        const actor = current.turn === 0 ? LEARNER : RIVAL;
        const next = engine.act(current, actor, action, now);
        if (!next) throw new Error(`A tutorial setup move was refused: ${action.type}`);
        return next;
    }, match);
}

const move = (at: number): Action => ({ type: "move", move: at });
const target = (id: number) => `[data-target="${id}"]`;

/** A game reached by playing `moves` from the start. */
function after(kind: PartyKind, moves: readonly number[]) {
    return (text: TutorialText, now: number) =>
        played(seated(kind, text, now), moves.map(move), now);
}

/** A board set by hand, for what a game reaches only after many moves. */
function board(kind: PartyKind, size: number, pieces: Readonly<Record<number, number>>) {
    return (text: TutorialText, now: number) => {
        const cells = new Array<number>(size).fill(-1);
        for (const [cell, piece] of Object.entries(pieces)) cells[Number(cell)] = piece;
        return { ...seated(kind, text, now), position: freshPosition(cells, 0) };
    };
}

const pick = (id: string, setup: TutorialStep["setup"], at: number): TutorialStep => ({
    id,
    setup,
    move: move(at),
    targets: [target(at)]
});

/** Checkers: a piece is picked up, then set down. */
const jump = (
    id: string,
    setup: TutorialStep["setup"],
    from: number,
    to: number
): TutorialStep => ({
    id,
    setup,
    move: move(from * 64 + to),
    targets: [target(from), target(to)]
});

/** Stones set so that sowing the first pit captures across. */
function capture(text: TutorialText, now: number): engine.Match {
    const cells = [2, 3, 0, 2, 4, 1, 6, 3, 4, 2, 5, 4, 3, 9];
    return { ...seated("mancala", text, now), position: { ...mancala.start(0), cells } };
}

/** The other side's fleet in every sea step, and the one the learner may place. */
export const TUTORIAL_FLEET: readonly sea.Ship[] = [
    { cell: 0, length: 5, horizontal: true },
    { cell: 23, length: 4, horizontal: true },
    { cell: 40, length: 3, horizontal: true },
    { cell: 66, length: 3, horizontal: true },
    { cell: 80, length: 2, horizontal: true }
];

const place: Action = { type: "place", ships: [...TUTORIAL_FLEET] };

/** The sea after the rival has placed, before the learner does. */
function placing(text: TutorialText, now: number): engine.Match {
    // The steps are set out shot for shot, each side in turn: a hit never shoots again here.
    const rules = { ...defaultRules("sea"), hitAgain: false };
    return engine.act(seated("sea", text, now, rules), RIVAL, place, now)!;
}

const shot = (cell: number, weapon: sea.Weapon = "shot"): Action => ({
    type: "shoot",
    cell,
    weapon,
    horizontal: true
});

/** Both fleets in, then `mine` shot by the learner, each answered with water. */
function shooting(mine: readonly number[] = []) {
    return (text: TutorialText, now: number) => {
        // Rows 2, 4 and 6 of the fleet above hold no ship
        const water = [10, 12, 14, 16, 18, 30, 32];
        const volleys = mine.flatMap((cell, index) => [shot(cell), shot(water[index]!)]);
        return played(placing(text, now), [place, ...volleys], now);
    };
}

const special = (
    id: Exclude<sea.Weapon, "shot">,
    cell: number,
    mine: readonly number[] = []
): TutorialStep => ({
    id,
    setup: shooting(mine),
    move: shot(cell, id),
    targets: [`[data-weapon="${id}"]`, target(cell)]
});

/** A race with the learner's pawns and the rival's where the step needs them. */
function track(mine: readonly number[], theirs: readonly number[], kind: "parchis" | "goose") {
    return (text: TutorialText, now: number): engine.Match => ({
        ...seated(kind, text, now),
        race: freshRace([[...mine], [...theirs]], 0)
    });
}

/** Four parchis pawns, the ones not given still at home. */
const four = (...out: number[]) => Array.from({ length: 4 }, (_, pawn) => out[pawn] ?? HOME);

/** A parchis throw already made: the learner picks which pawn takes it. */
function thrown(
    id: string,
    face: number,
    pawn: number,
    mine: readonly number[],
    theirs: readonly number[] = four()
): TutorialStep {
    const set = track(mine, theirs, "parchis");
    return {
        id,
        setup: (text, now) =>
            engine.act(set(text, now), LEARNER, { type: "roll" }, now, loaded([face]))!,
        move: move(encodeMove(pawn, face)),
        targets: [`[data-pawn="0-${pawn}"]`]
    };
}

/** Parchis: the squares a capture won, still to be moved. */
const bonus: TutorialStep = {
    id: "bonus",
    setup: (text, now) => {
        const match = track(four(5), four(), "parchis")(text, now);
        return { ...match, race: { ...match.race!, step: "move", bonus: [20] } };
    },
    move: move(encodeMove(0, 20)),
    targets: ['[data-pawn="0-0"]']
};

/** Goose: one throw from the square `from`. */
const toss = (id: string, from: number, face: number): TutorialStep => ({
    id,
    setup: track([from], [0], "goose"),
    move: { type: "roll" },
    faces: [face],
    targets: ['[data-action="roll"]']
});

/** A chess move as it travels, from and to squares with a1 as 0. */
const chessMove = (from: number, to: number) => from * 64 + to;

/** Chess: a position reached by real moves, then a piece picked up and set down. */
function chess(
    id: string,
    opening: readonly (readonly [number, number])[],
    from: number,
    to: number
): TutorialStep {
    return {
        id,
        setup: after(
            "chess",
            opening.map(([a, b]) => chessMove(a, b))
        ),
        move: move(chessMove(from, to)),
        targets: [target(from), target(to)]
    };
}

const E4 = [12, 28] as const;
const E5 = [52, 36] as const;

/** Castling travels as the king taking its own rook; the king is pressed to g1. */
const castle: TutorialStep = {
    ...chess("castling", [E4, E5, [6, 21], [57, 42], [5, 26], [61, 34]], 4, 7),
    targets: [target(4), target(6)]
};

const promote: TutorialStep = {
    ...chess(
        "promotion",
        [[15, 31], [54, 38], [31, 38], [55, 47], [38, 47], [61, 54], [47, 54], [52, 44]],
        54,
        63
    ),
    move: { type: "move", move: chessMove(54, 63), promotion: "q" },
    targets: [target(54), target(63), '[data-promote="q"]']
};

/** Twin cards dealt by hand, so the tutorial knows where the twins are. */
function cards(open: readonly number[]) {
    return (text: TutorialText, now: number): engine.Match => {
        const rules = { ...defaultRules("memory"), size: "4x3" };
        const match = seated("memory", text, now, rules);
        const deck = [0, 1, 2, 3, 0, 4, 5, 2, 1, 5, 3, 4];
        const board = { ...match.memory!.boards[0]!, deck, open };
        return { ...match, memory: { ...match.memory!, turn: 0, boards: [board] } };
    };
}

/** A small field set by hand: mines in two corners, `open` already dug. */
function field(open: readonly number[], flags: readonly number[] = []) {
    return (text: TutorialText, now: number): engine.Match => {
        const rules = { ...defaultRules("mines"), players: 1, difficulty: "beginner" };
        const match = seated("mines", text, now, rules);
        const state = match.mines!;
        const size = state.width * state.height;
        const mine = Array.from({ length: size }, (_, cell) => TUTORIAL_MINES.includes(cell));
        const shown = Array.from({ length: size }, (_, cell) => open.includes(cell));
        const marks = Array.from({ length: size }, (_, cell) => (flags.includes(cell) ? 1 : 0));
        return {
            ...match,
            mines: {
                ...state,
                total: TUTORIAL_MINES.length,
                mine,
                solvable: true,
                boards: [{ open: shown, hit: [] }],
                marks: [marks as (0 | 1)[]]
            }
        };
    };
}

/** A word both languages have, over a first try that shares one letter. */
function words(guesses: readonly string[]) {
    return (text: TutorialText, now: number): engine.Match => {
        const rules = { ...defaultRules("word"), players: 1, daily: false };
        const match = seated("word", text, now, rules);
        return { ...match, word: { ...match.word!, answer: "piano", boards: [guesses] } };
    };
}

/** Types a word and sends it. */
const spell = (word: string) => [
    ...[...word].map((letter) => `[data-key="${letter}"]`),
    '[data-key="enter"]'
];

/** Alone, before the signal is armed or just after it showed. */
function spark(shown: boolean) {
    return (text: TutorialText, now: number): engine.Match => {
        const rules = { ...defaultRules("reaction"), players: 1 };
        const match = seated("reaction", text, now, rules);
        const state = { ...match.reaction!, seed: "tutorial" };
        return {
            ...match,
            reaction: shown ? { ...state, goAt: now - 10, armed: 1 } : state
        };
    };
}

const TUTORIAL_MINES: readonly number[] = [10, 8, 72, 80];
const dig = (cell: number, what: "open" | "mark" | "chord"): Action => ({
    type: "dig",
    cell,
    do: what
});

/** A bingo card whose top row is 7, 23, 41, 62 and 85. */
const BINGO_CARD = [
    [7, 0, 23, 0, 41, 0, 62, 0, 85],
    [0, 14, 0, 36, 0, 55, 0, 71, 88],
    [9, 0, 28, 0, 47, 0, 68, 79, 0]
].flat();

/** The learner alone with that card, those balls out and `marks` marked. */
function hall(balls: readonly number[], marks: readonly number[]) {
    return (text: TutorialText, now: number): engine.Match => {
        const rules = defaultRules("bingo");
        const match = engine.joinMatch(
            engine.createMatch("bingo", { rules }),
            { id: "0", name: text.you },
            now
        )!;
        const state = {
            ...startBingo(rules, 1),
            order: balls,
            count: balls.length,
            step: "calling" as const,
            cards: [[BINGO_CARD]],
            marks: [marks]
        };
        return { ...match, phase: "playing", bingo: state };
    };
}

const tileOf = (low: number, high: number) =>
    TILES.findIndex(([a, b]) => a === low && b === high);

/** Two at the table, the learner to move on a chain already started. */
function chain(
    laid: readonly (readonly [number, number])[],
    hand: readonly (readonly [number, number])[]
) {
    return (text: TutorialText, now: number): engine.Match => {
        const rules = { ...defaultRules("dominoes"), players: "2" };
        const match = seated("dominoes", text, now, rules);
        const rival = [tileOf(5, 6), tileOf(2, 4), tileOf(0, 5)];
        const state = {
            ...startDominoes(rules, 2),
            chain: laid.map(([a, b]) => ({ tile: tileOf(Math.min(a, b), Math.max(a, b)), a, b })),
            hands: [hand.map(([low, high]) => tileOf(low, high)), rival],
            stock: [],
            opener: null,
            turn: 0
        };
        return { ...match, dominoes: state };
    };
}

const domino = (tile: number) => `[data-tile="${tile}"]`;

export const TUTORIALS: Readonly<Partial<Record<PartyKind, readonly TutorialStep[]>>> = {
    shed: CARD_TUTORIAL,
    brisca: BRISCA_TUTORIAL,
    chinchon: CHINCHON_TUTORIAL,
    pool: POOL_TUTORIAL,
    three: [
        pick("mark", after("three", []), 4),
        pick("win", after("three", [0, 3, 1, 4]), 2)
    ],
    four: [
        pick("drop", after("four", []), 3),
        pick("win", after("four", [0, 0, 1, 1, 2, 2]), 3)
    ],
    sea: [
        { id: "place", setup: placing, move: place, targets: ['[data-action="place"]'] },
        { id: "shot", setup: shooting(), move: shot(23), targets: [target(23)] },
        special("sonar", 51),
        special("torpedo", 29),
        // The bomb opens after two sunk ships
        special("bomb", 67, [40, 41, 42, 80, 81])
    ],
    gomoku: [
        pick("stone", after("gomoku", []), 112),
        pick("five", after("gomoku", [112, 97, 113, 98, 114, 99, 115, 82]), 116)
    ],
    reversi: [
        pick("flip", after("reversi", []), 19),
        pick("corner", board("reversi", 64, { 1: 1, 2: 1, 3: 0, 27: 1, 28: 0, 35: 0, 36: 1 }), 0)
    ],
    checkers: [
        jump("move", after("checkers", []), 40, 33),
        jump("capture", board("checkers", 64, { 1: 1, 35: 1, 42: 0 }), 42, 28),
        jump("king", board("checkers", 64, { 10: 0, 23: 1 }), 10, 1)
    ],
    dots: [
        pick("line", after("dots", []), 12),
        pick("box", after("dots", [0, 5, 30, 20]), 31)
    ],
    mancala: [
        pick("sow", after("mancala", []), 0),
        pick("again", after("mancala", []), 2),
        pick("capture", capture, 0)
    ],
    parchis: [
        thrown("leave", 5, 0, four()),
        thrown("move", 3, 0, four(0)),
        thrown("capture", 3, 0, four(2), four(39)),
        bonus,
        thrown("safe", 3, 0, four(4), four(41)),
        thrown("barrier", 3, 1, four(10, 7)),
        thrown("goal", 3, 0, four(68, 20))
    ],
    goose: [
        toss("roll", 0, 3),
        toss("goose", 2, 3),
        toss("bridge", 2, 4),
        toss("inn", 16, 3),
        toss("prison", 49, 3),
        toss("death", 55, 3),
        toss("finish", 60, 3)
    ],
    chess: [
        chess("pawn", [], 12, 28),
        chess("knight", [E4, E5], 6, 21),
        chess("bishop", [E4, E5], 5, 26),
        chess("capture", [E4, [51, 35]], 28, 35),
        chess("check", [E4, [51, 43]], 5, 33),
        castle,
        chess("enPassant", [E4, [48, 40], [28, 36], [51, 35]], 36, 43),
        promote,
        chess("mate", [E4, E5, [5, 26], [57, 42], [3, 39], [62, 45]], 39, 53)
    ],
    trivia: [
        {
            id: "answer",
            setup: (text, now) => spun(text, now),
            move: { type: "answer", choice: 1 },
            targets: ['[data-choice="1"]']
        },
        {
            id: "token",
            setup: (text, now) => {
                const asked = spun(text, now - 4000);
                return engine.act(asked, LEARNER, { type: "answer", choice: 1 }, now - 2000)!;
            },
            move: { type: "next", phase: "reveal", index: 0 },
            targets: ['[data-action="next"]']
        }
    ],
    draw: [
        {
            id: "pick",
            setup: (text, now) => drawing(text, now),
            move: { type: "pick", choice: 0 },
            targets: ['[data-choice="0"]']
        },
        {
            id: "paint",
            setup: (text, now) =>
                engine.act(
                    drawing(text, now),
                    LEARNER,
                    { type: "pick", choice: 0 },
                    now,
                    inOrder
                )!,
            move: { type: "ink", turn: 1, change: { do: "fill", color: 7, x: 500, y: 375 } },
            targets: ['[data-action="tool-fill"]', '[data-color="7"]', '[data-target="canvas"]']
        }
    ],
    memory: [
        { id: "flip", setup: cards([]), move: { type: "flip", card: 0 }, targets: [target(0)] },
        { id: "pair", setup: cards([0]), move: { type: "flip", card: 4 }, targets: [target(4)] }
    ],
    mines: [
        {
            id: "dig",
            setup: field([]),
            move: dig(40, "open"),
            targets: [target(40)]
        },
        {
            id: "flag",
            setup: field([0, 1]),
            move: dig(10, "mark"),
            targets: ['[data-action="mark-mode"]', target(10)]
        },
        { id: "chord", setup: field([1], [10]), move: dig(1, "chord"), targets: [target(1)] }
    ],
    word: [
        {
            id: "guess",
            setup: words([]),
            move: { type: "guess", word: "metal" },
            targets: spell("metal")
        },
        {
            id: "solve",
            setup: words(["metal"]),
            move: { type: "guess", word: "piano" },
            targets: spell("piano")
        }
    ],
    reaction: [
        { id: "arm", setup: spark(false), move: { type: "arm" }, targets: ['[data-target="pad"]'] },
        {
            id: "tap",
            setup: spark(true),
            move: { type: "tap", round: 0, ms: 300 },
            targets: ['[data-target="pad"]']
        }
    ],
    bingo: [
        {
            id: "mark",
            setup: hall([7], []),
            move: { type: "bingo", do: "mark", number: 7 },
            targets: ['[data-target="n7"]']
        },
        {
            id: "claim",
            setup: hall([7, 23, 41, 62, 85], [7, 23, 41, 62, 85]),
            move: { type: "bingo", do: "claim", card: 0 },
            targets: ['[data-action="claim-0"]']
        }
    ],
    dominoes: [
        {
            id: "play",
            setup: chain(
                [[4, 6]],
                [
                    [2, 6],
                    [1, 1],
                    [3, 5]
                ]
            ),
            move: { type: "domino", do: "play", tile: tileOf(2, 6), end: "right" },
            targets: [domino(tileOf(2, 6))]
        },
        {
            id: "end",
            setup: chain(
                [
                    [2, 6],
                    [6, 5]
                ],
                [
                    [2, 5],
                    [1, 1]
                ]
            ),
            move: { type: "domino", do: "play", tile: tileOf(2, 5), end: "left" },
            targets: [domino(tileOf(2, 5)), '[data-end="left"]']
        },
        {
            id: "pass",
            setup: chain(
                [[6, 6]],
                [
                    [1, 2],
                    [3, 4]
                ]
            ),
            move: { type: "domino", do: "pass" },
            targets: ['[data-action="pass"]']
        }
    ],
    quiz: [
        {
            id: "answer",
            setup: (text, now) =>
                engine.act(seated("quiz", text, now), LEARNER, { type: "start" }, now)!,
            move: { type: "answer", choice: 1 },
            targets: ['[data-choice="1"]']
        },
        {
            id: "score",
            setup: (text, now) => {
                const start: Action = { type: "start" };
                const asked = engine.act(seated("quiz", text, now), LEARNER, start, now - 4000)!;
                return engine.act(asked, LEARNER, { type: "answer", choice: 1 }, now - 2000)!;
            },
            move: { type: "next", phase: "reveal", index: 0 },
            targets: ['[data-action="next"]']
        }
    ]
};

/** Whether a game has a guided tutorial. */
export const hasTutorial = (kind: PartyKind): boolean => kind in TUTORIALS;
