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
import { wordBot } from "./word/rules";
import { botMs } from "./reaction/rules";
import { memoryBot } from "./memory/rules";
import { bingoBot } from "./bingo/rules";
import { dominoBot } from "./dominoes/rules";
import { poolShot, type Skill } from "./pool/bot";
import { boardMove } from "./boards/computer";
import type { Action } from "./schema";
import { botAction } from "./shed/bot";
import { shedView } from "./shed/game";
import { briscaBot } from "./brisca/bot";
import { briscaView } from "./brisca/game";
import { chinchonBot } from "./chinchon/bot";
import { chinchonView } from "./chinchon/game";
import { randomFleet } from "./rules/sea";

/** How long the computer seems to think. */
export const THINK_MS = 700;
/** Longer in a race game: the dice and the pawn have to be seen to land. */
export const RACE_THINK_MS = 1400;
/** While somebody has not called their last card: their chance to do it. */
export const CATCH_THINK_MS = 2500;

/** A puzzle's computer is slower when easy: in a race that is its handicap. */
const PUZZLE_THINK_MS = { easy: 1800, hard: 1000 } as const;

const WORD_THINK_MS = { easy: 14_000, hard: 9000 } as const;
const REACTED_MS = { easy: 600, hard: 350 } as const;
const BINGO_CLAIM_MS = { easy: 3200, hard: 1800 } as const;
const DOMINO_THINK_MS = 1300;

/** How long the computer waits before its next move in this match. */
export function thinkMs(
    match: Pick<engine.Match, "kind" | "shed"> & Partial<Pick<engine.Match, "reaction" | "pool">>,
    level: ai.Level
): number {
    // Typing a word takes a person a while; so does the computer
    if (match.kind === "word") return WORD_THINK_MS[level];
    if (match.kind === "reaction") {
        const goAt = match.reaction?.goAt;
        // Past the signal by the slowest time the computer claims
        return goAt ? Math.max(100, goAt - Date.now() + REACTED_MS[level]) : THINK_MS;
    }
    // Slow enough that a person who has the same line may say it first
    if (match.kind === "bingo") return BINGO_CLAIM_MS[level];
    if (match.kind === "dominoes") return DOMINO_THINK_MS;
    if (engine.isPuzzleKind(match.kind)) return PUZZLE_THINK_MS[level];
    // A card or a die has to be seen to land
    if (isRaceKind(match.kind) || match.kind === "brisca" || match.kind === "chinchon")
        return RACE_THINK_MS;
    if (match.shed) return match.shed.exposed === null ? RACE_THINK_MS : CATCH_THINK_MS;
    // Not before the last shot has been watched to its end
    if (match.kind === "pool") return (match.pool?.last?.ms ?? 0) + THINK_MS * 2;
    return THINK_MS;
}

/** The computer's next action from `seat`, or null when nothing waits on it. */
export function computerAction(match: engine.Match, seat: number, level: ai.Level): Action | null {
    // Chess is searched in the background (`chess/bot`), not here
    if (engine.isAsking(match.kind) || match.kind === "chess") return null;
    const playerId = match.players[seat]?.id;
    if (!playerId) return null;
    if (isRaceKind(match.kind)) {
        const { race, rules } = match;
        if (match.phase !== "playing" || !race || race.turn !== seat) return null;
        return race.step === "roll"
            ? { type: "roll" }
            : { type: "move", move: RACES[match.kind].bot(race, rules, level, Math.random) };
    }
    if (match.kind === "shed") {
        if (match.phase !== "playing" || !match.shed) return null;
        return botAction(
            shedView(match.shed, seat, match.rules),
            seat,
            level,
            match.rules,
            match.players.every((each) => each.computer)
        );
    }
    if (match.kind === "brisca" || match.kind === "chinchon") {
        if (match.phase !== "playing") return null;
        const alone = match.players.every((each) => each.computer);
        const { brisca, chinchon, rules } = match;
        if (brisca) return briscaBot(briscaView(brisca, seat, rules), seat, level, alone);
        return chinchon
            ? chinchonBot(chinchonView(chinchon, seat, rules), level, rules, alone)
            : null;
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
    if (match.kind === "word") {
        const guess = match.word && wordBot(match.word, seat, level, Math.random);
        return match.phase === "playing" && guess ? { type: "guess", word: guess } : null;
    }
    if (match.kind === "reaction") {
        const state = match.reaction;
        if (match.phase !== "playing" || !state) return null;
        if (state.mode === "turns" && state.turn !== seat) return null;
        if (state.results[state.round]![seat] !== null) return null;
        if (state.goAt === null) return { type: "arm" };
        // The rules refuse it until that long after the signal
        return { type: "tap", round: state.round, ms: botMs(state, seat, level) };
    }
    if (match.kind === "bingo") {
        const card =
            match.phase === "playing" && match.bingo
                ? bingoBot(match.bingo, seat, match.rules)
                : null;
        return card === null ? null : { type: "bingo", do: "claim", card };
    }
    if (match.kind === "dominoes") {
        const move =
            match.phase === "playing" && match.dominoes
                ? dominoBot(match.dominoes, seat, match.rules, level, Math.random)
                : null;
        return move && { type: "domino", ...move };
    }
    if (seat !== 0 && seat !== 1) return null;
    if (match.phase === "placing")
        return match.fleets[seat] ? null : { type: "place", ships: randomFleet(Math.random, match.rules) };
    if (match.phase !== "playing" || match.turn !== seat) return null;
    // Its skill is one of the match's own rules, which has three of them
    if (match.kind === "pool") {
        const skill = match.rules.skill as Skill;
        return match.pool
            ? { type: "pool", ...poolShot(match.pool, (seat % 2) as 0 | 1, skill, match.rules) }
            : null;
    }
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
