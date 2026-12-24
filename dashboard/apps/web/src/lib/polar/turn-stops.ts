/**
 * The sentences Polar's own agent ends a turn with when it stops short of an
 * answer - out of steps, or caught repeating one call (`native/loop-guard.ts`)
 * - and how the thread recognizes them, so it can offer Continue. The agent
 * writes them into its transcript as its last words; the thread reads them
 * back from the stored answer. Pure and client-safe.
 */

const STEP_LIMIT_START = "Stopped after ";
const STEP_LIMIT_MARK = " steps, the most one turn takes.";
const LOOP_START = "Stopped: Polar made the same ";

/** A turn that ran out of steps. */
export function stepLimitText(steps: number): string {
    return `${STEP_LIMIT_START}${steps}${STEP_LIMIT_MARK} Press Continue to pick up where it left off.`;
}

/** A turn the loop guard stopped: `name` called with the same input `count` times. */
export function loopText(name: string, count: number): string {
    return `${LOOP_START}${name} call with the same input ${count} times in a row and was not getting anywhere. Say how to go on, or press Continue to let it try again.`;
}

export type TurnStop = "steps" | "loop";

/** How an answer says its turn stopped short, or null for one that did not. */
export function turnStop(answer: string): TurnStop | null {
    const last = answer.trimEnd().split("\n").at(-1)?.trim() ?? "";
    if (last.startsWith(STEP_LIMIT_START) && last.includes(STEP_LIMIT_MARK)) return "steps";
    if (last.startsWith(LOOP_START)) return "loop";
    return null;
}

/** What Continue sends: the same task, picked up where it stopped. */
export const CONTINUE_PROMPT = "Continue where you left off.";
