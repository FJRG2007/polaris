/**
 * The loop guard of a native turn: a model that keeps making the same call
 * with the same input is stuck, and every repeat spends a step and tokens on
 * an answer it already has. After `LOOP_REPEATS` identical calls in a row the
 * turn stops with a sentence that says which call it was.
 *
 * Calls that wait on something by design (a background command's output, a
 * task list, a watch) are never counted: asking again is how they are used.
 *
 * Pure: the engine feeds it each call in the order the model made them.
 */

import { loopText } from "@/lib/polar/turn-stops";

/** Identical calls in a row that stop the turn. */
export const LOOP_REPEATS = 3;

/** Tools asked again on purpose while something else runs. */
const POLLING_TOOLS = new Set(["BashOutput", "TaskOutput", "TaskGet", "TaskList", "Monitor", "CronList"]);

/** The same input in any key order is the same call. */
function stable(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
    if (value && typeof value === "object") {
        const entries = Object.entries(value as Record<string, unknown>)
            .filter(([, inner]) => inner !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return `{${entries.map(([key, inner]) => `${JSON.stringify(key)}:${stable(inner)}`).join(",")}}`;
    }
    return JSON.stringify(value) ?? "null";
}

export class LoopGuard {
    private last: string | null = null;
    private count = 0;

    constructor(private readonly repeats: number = LOOP_REPEATS) {}

    /**
     * Records one call; answers the sentence the turn stops with when this
     * call makes `repeats` identical ones in a row, else null.
     */
    record(name: string, input: unknown): string | null {
        if (POLLING_TOOLS.has(name)) {
            this.last = null;
            this.count = 0;
            return null;
        }
        const key = `${name}\u0000${stable(input)}`;
        this.count = key === this.last ? this.count + 1 : 1;
        this.last = key;
        if (this.count < this.repeats) return null;
        return loopText(name, this.count);
    }
}
