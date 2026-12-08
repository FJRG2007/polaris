/**
 * Output speed, graded against what working in a coding agent expects: fast
 * enough that a long answer streams ahead of the reader. The grade only ever
 * comes from a figure a source published; no figure is "unmeasured", never a
 * guess from the model's size or name.
 */

export type SpeedGrade = "fast" | "ok" | "slow" | "unmeasured";

/** Output tokens per second. At or above FAST_TPS streams comfortably. */
export const FAST_TPS = 80;
/** Below SLOW_TPS a long answer is a wait. */
export const SLOW_TPS = 35;

export function gradeSpeed(tokensPerSec: number | null | undefined): SpeedGrade {
    if (tokensPerSec === null || tokensPerSec === undefined || !Number.isFinite(tokensPerSec) || tokensPerSec <= 0) return "unmeasured";
    if (tokensPerSec >= FAST_TPS) return "fast";
    if (tokensPerSec >= SLOW_TPS) return "ok";
    return "slow";
}
