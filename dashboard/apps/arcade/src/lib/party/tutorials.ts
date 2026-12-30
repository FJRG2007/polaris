/**
 * The guided tutorial of every party game, as data: each step is a position set
 * up through the real engine, the move the learner is asked to play and where
 * on screen to press. The learner is always the first seat.
 */

import * as sea from "./rules/sea";
import * as engine from "./engine";
import { mancala } from "./boards/mancala";
import { freshPosition } from "./boards/types";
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
}

export interface TutorialStep {
    /** Its key in the messages: `party.tutorial.steps.<kind>.<id>`. */
    readonly id: string;
    readonly setup: (text: TutorialText, now: number) => engine.Match;
    /** The move asked for. Placing a fleet accepts any fleet. */
    readonly move: Action;
    /** What to press, in order: the first one not pressed yet is pointed at. */
    readonly targets: readonly string[];
}

function seated(
    kind: PartyKind,
    text: TutorialText,
    now: number,
    rules?: HouseRules
): engine.Match {
    const quiz = kind === "quiz" ? text.quiz : null;
    let match = engine.createMatch(kind, { quiz, rules, seed: "tutorial" });
    const alone = kind === "quiz" || rules?.players === 1;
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
    return engine.act(seated("sea", text, now), RIVAL, place, now)!;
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

const TUTORIAL_MINES: readonly number[] = [10, 8, 72, 80];
const dig = (cell: number, what: "open" | "mark" | "chord"): Action => ({
    type: "dig",
    cell,
    do: what
});

export const TUTORIALS: Readonly<Partial<Record<PartyKind, readonly TutorialStep[]>>> = {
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

/** The dice race games have no guided tutorial yet. */
export const hasTutorial = (kind: PartyKind): boolean => kind in TUTORIALS;
