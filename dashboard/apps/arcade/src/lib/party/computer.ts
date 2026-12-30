/**
 * What the computer does in a board game, from whichever seat it holds: on one
 * device (`screens/party/local-match`) and in a match the server hosts, such as
 * one on a TV (`match-store`). It sees what its seat may see, never the other
 * side's ships.
 */

import * as ai from "./ai";
import * as engine from "./engine";
import { isBoardKind } from "./boards/rules";
import { isRaceKind, RACES } from "./race/rules";
import { minesBot } from "./mines/rules";
import { memoryBot } from "./memory/rules";
import { boardMove } from "./boards/computer";
import type { Action } from "./schema";
import { randomFleet } from "./rules/sea";

/** How long the computer seems to think. */
export const THINK_MS = 700;
/** Longer in a race game: the dice and the pawn have to be seen to land. */
export const RACE_THINK_MS = 1400;

/** A puzzle's computer is slower when easy: in a race that is its handicap. */
const PUZZLE_THINK_MS = { easy: 1800, hard: 1000 } as const;

export function thinkMs(kind: engine.Match["kind"], level: ai.Level): number {
    if (engine.isPuzzleKind(kind)) return PUZZLE_THINK_MS[level];
    return isRaceKind(kind) ? RACE_THINK_MS : THINK_MS;
}

/** The computer's next action from `seat`, or null when nothing waits on it. */
export function computerAction(match: engine.Match, seat: number, level: ai.Level): Action | null {
    // Chess is searched in the background (`chess/bot`), not here
    if (match.kind === "quiz" || match.kind === "chess") return null;
    const playerId = match.players[seat]?.id;
    if (!playerId) return null;
    if (isRaceKind(match.kind)) {
        const { race, rules } = match;
        if (match.phase !== "playing" || !race || race.turn !== seat) return null;
        return race.step === "roll"
            ? { type: "roll" }
            : { type: "move", move: RACES[match.kind].bot(race, rules, level, Math.random) };
    }
    if (match.kind === "memory") {
        const { memory } = match;
        const card = memory && memoryBot(memory, seat, level, Math.random);
        return match.phase === "playing" && card !== null ? { type: "flip", card } : null;
    }
    if (match.kind === "mines") {
        const { mines } = match;
        const dug = mines && minesBot(mines, seat, level, Math.random);
        return match.phase === "playing" && dug ? { type: "dig", ...dug } : null;
    }
    if (seat !== 0 && seat !== 1) return null;
    if (match.phase === "placing")
        return match.fleets[seat] ? null : { type: "place", ships: randomFleet(Math.random, match.rules) };
    if (match.phase !== "playing" || match.turn !== seat) return null;
    if (isBoardKind(match.kind))
        return match.position
            ? { type: "move", move: boardMove(match.kind, match.position, level) }
            : null;
    if (match.kind !== "sea") {
        return {
            type: "move",
            move: ai.gridMove(match.board, engine.shapeOf(match.kind, match.rules), seat, level)
        };
    }
    // From what its own shots have shown: the other side's board as this seat sees it
    const sides = engine.viewFor(match, { host: false, playerId }, 0).sides!;
    const seen = sides[seat === 0 ? 1 : 0];
    return {
        type: "shoot",
        ...ai.seaMove({ ...seen, arsenal: sides[seat].arsenal, rules: match.rules }, level)
    };
}
