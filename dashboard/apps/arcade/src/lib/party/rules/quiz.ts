/** Quiz scoring: a right answer is worth half its points for being right and
 *  the other half for how much of the time was left. A wrong one, nothing. */

export const MAX_QUESTION_POINTS = 1000;

export function quizPoints(correct: boolean, elapsedMs: number, limitMs: number): number {
    if (!correct || limitMs <= 0) return 0;
    const left = 1 - Math.min(Math.max(elapsedMs, 0), limitMs) / limitMs;
    return Math.round((MAX_QUESTION_POINTS / 2) * (1 + left));
}
