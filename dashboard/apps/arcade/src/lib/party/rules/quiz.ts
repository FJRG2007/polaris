/** Quiz scoring: a right answer is worth half its points for being right and
 *  the other half for how much of the time was left. A wrong one, nothing. */

import { toggle, type RuleOptions } from "./options";

export const MAX_QUESTION_POINTS = 1000;

export const QUIZ_OPTIONS: RuleOptions = { speedBonus: toggle(true) };

export function quizPoints(
    correct: boolean,
    elapsedMs: number,
    limitMs: number,
    speedBonus = true
): number {
    if (!correct || limitMs <= 0) return 0;
    if (!speedBonus) return MAX_QUESTION_POINTS;
    const left = 1 - Math.min(Math.max(elapsedMs, 0), limitMs) / limitMs;
    return Math.round((MAX_QUESTION_POINTS / 2) * (1 + left));
}
