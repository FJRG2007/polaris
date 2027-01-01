/**
 * Walking a tutorial: one step at a time, each move checked by the game's rules.
 * A wrong move changes nothing and asks for a hint; it never ends anything.
 */

import * as engine from "../../../lib/party/engine";
import type { Action } from "../../../lib/party/schema";
import { LEARNER, loaded, type TutorialStep, type TutorialText } from "../../../lib/party/tutorials";

/** How long the learner is taken to have thought, for what is scored by time. */
const THOUGHT_MS = 2000;

export interface TutorialState {
    /** The step on screen; the number of steps once all are done. */
    readonly index: number;
    /** Null once all are done. */
    readonly match: engine.Match | null;
    /** When the step was set up. */
    readonly now: number;
    /** Its move was made: the result is on screen. */
    readonly done: boolean;
    /** Wrong tries at this step. */
    readonly misses: number;
}

export function openStep(
    steps: readonly TutorialStep[],
    index: number,
    text: TutorialText,
    now: number
): TutorialState {
    const match = steps[index]?.setup(text, now) ?? null;
    return { index, match, now, done: false, misses: 0 };
}

function asked(expected: Action, action: Action): boolean {
    if (action.type !== expected.type) return false;
    switch (action.type) {
        case "move":
            return (
                expected.type === "move" &&
                action.move === expected.move &&
                action.promotion === expected.promotion
            );
        case "shoot":
            return (
                expected.type === "shoot" &&
                action.cell === expected.cell &&
                (action.weapon ?? "shot") === (expected.weapon ?? "shot") &&
                // Which way only matters to a torpedo
                (expected.weapon !== "torpedo" || action.horizontal !== false)
            );
        case "card":
            return (
                expected.type === "card" &&
                action.do === expected.do &&
                action.card === expected.card &&
                action.color === expected.color
            );
        case "flip":
            return expected.type === "flip" && action.card === expected.card;
        case "dig":
            return (
                expected.type === "dig" &&
                action.cell === expected.cell &&
                action.do === expected.do
            );
        case "guess":
            return expected.type === "guess" && action.word === expected.word;
        case "pick":
            return expected.type === "pick" && action.choice === expected.choice;
        case "ink":
            return expected.type === "ink" && action.change.do === expected.change.do;
        case "bingo":
            return (
                expected.type === "bingo" &&
                action.do === expected.do &&
                action.number === expected.number
            );
        case "domino":
            return (
                expected.type === "domino" &&
                action.do === expected.do &&
                action.tile === expected.tile &&
                (!expected.end || action.end === expected.end)
            );
        case "answer":
            return expected.type === "answer" && action.choice === expected.choice;
        default:
            return true;
    }
}

export const missed = (state: TutorialState): TutorialState =>
    state.done ? state : { ...state, misses: state.misses + 1 };

/** The tutorial after the learner tries `action`. */
export function attempt(state: TutorialState, step: TutorialStep, action: Action): TutorialState {
    if (state.done || !state.match) return state;
    const next = asked(step.move, action)
        ? engine.act(
              state.match,
              LEARNER,
              action,
              state.now + THOUGHT_MS,
              step.faces && loaded(step.faces)
          )
        : null;
    // A pool lesson is passed by potting something, cleanly
    const short = next?.pool && (next.pool.foul || !next.pool.last?.potted.length);
    return next && !short ? { ...state, match: next, done: true } : missed(state);
}
