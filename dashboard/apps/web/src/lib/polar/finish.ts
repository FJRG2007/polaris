/**
 * Work left to finish on its own: what a Code task does with its result when
 * nobody is there. The agent keeps going toward a goal made from the task
 * itself (`lib/polar/goals.ts`), a question it asks is answered with "decide
 * yourself", and once the work is done Polaris pushes the branch, opens the
 * pull request or merges it with the person's own account.
 *
 * Kept inside the session's goal, so clearing the goal hands the work back to
 * the person. Shared by the screen and the server: no server-only imports.
 */

import { z } from "zod";

/** What happens with the work, from the least to the most. */
export const FINISH_MODES = ["branch", "pull", "merge"] as const;
export type FinishMode = (typeof FINISH_MODES)[number];

/**
 * `working` until the goal ends; `saved` with the branch pushed; `opened` with
 * a pull request up, whose checks and comments are still followed; `merged` and
 * `closed` as GitHub reports them; `stopped` when it needs the person.
 */
export const FINISH_STATUSES = [
    "working",
    "saved",
    "opened",
    "merged",
    "closed",
    "stopped"
] as const;
export type FinishStatus = (typeof FINISH_STATUSES)[number];

/** Why it stopped short of what was asked. */
export const FINISH_REASONS = [
    "limit",
    "usage",
    "impossible",
    "idle",
    "push",
    "noChanges",
    "github",
    "protected",
    "refused",
    "behind",
    "late",
    "machine"
] as const;
export type FinishReason = (typeof FINISH_REASONS)[number];

export const finishModeSchema = z.enum(FINISH_MODES);
export const finishSchema = z.object({
    mode: finishModeSchema,
    status: z.enum(FINISH_STATUSES),
    /** The pull request, once there is one. */
    number: z.number().int().positive().nullable(),
    /** When the status was last written, or the branch last pushed. */
    at: z.number().int().min(0),
    /** The commit a merge is waiting on; a new one starts `at` again. */
    head: z.string().nullish(),
    /** The failures in a row behind it, and when the last one was tried again. */
    retry: z.object({ count: z.number().int().min(0), at: z.number().int().min(0) }).nullish(),
    reason: z.enum(FINISH_REASONS).nullable()
});
export type PolarFinish = z.infer<typeof finishSchema>;

/** Until it is done, days included: these only end work that never would. What
 *  stops a task that gets nowhere is `GOAL_IDLE_MAX` and `GOAL_STILL_MAX`. */
export const FINISH_TURNS_MAX = 2_000;
export const FINISH_MINUTES_MAX = 14 * 24 * 60;

/** A turn that failed (the provider down, a limit with no known reset) is tried
 *  again after this long, twice as long each time, up to an hour apart. */
export const RETRY_FIRST_MS = 5 * 60_000;
export const RETRY_MOST_MS = 60 * 60_000;
/** Working this long since the last retry starts the waits over. */
const RETRY_FORGET_MS = 2 * 60 * 60_000;
/** Times in a row a machine that ended is started again before giving up. */
export const RESTARTS_MAX = 6;
/** No sign of life this long in the middle of a turn: it is stuck. Longer than
 *  any one command a coding tool waits for. */
export const STALL_MS = 90 * 60_000;

/** How long after a push its checks may still be registering. */
export const CHECKS_GRACE_MS = 2 * 60_000;
/** How long GitHub may report a branch as blocked before it is taken to mean
 *  a rule only a person can satisfy. */
export const BLOCKED_GRACE_MS = 15 * 60_000;

/** The line an agent ends on when everything asked for is done. Read only
 *  where no model could judge the work. */
export const FINISH_DONE_MARK = "TASK COMPLETE";

/** What a question gets when nobody is there to answer it. */
export const NOBODY_THERE =
    "Nobody is available to answer: this task was left to finish on its own. Decide yourself, pick the safest option that fits what was asked, say which one you took and carry on.";

/** What an action its permissions would ask about gets when nobody is there. */
export const NOT_ALLOWED_ALONE =
    "Nobody is available to approve this, and the permissions this task was given do not cover it. Do not ask again: reach the goal another way, or leave this part out and say so at the end.";

/**
 * The retry of work left on its own that failed at `failedAt`, or null while it
 * is too soon for one.
 */
export function retryDue(
    finish: PolarFinish,
    failedAt: number,
    now: number
): { count: number; at: number } | null {
    const before = finish.retry;
    const count = before && failedAt - before.at < RETRY_FORGET_MS ? before.count : 0;
    const wait = Math.min(RETRY_FIRST_MS * 2 ** Math.min(count, 10), RETRY_MOST_MS);
    // From the last try when nothing was heard after it.
    return now - Math.max(failedAt, before?.at ?? 0) >= wait ? { count: count + 1, at: now } : null;
}

export function newFinish(mode: FinishMode, now: number): PolarFinish {
    return { mode, status: "working", number: null, at: now, reason: null };
}

/** A stored mode, or null for none and for one this version does not know. */
export const readFinishMode = (value: unknown): FinishMode | null =>
    FINISH_MODES.find((mode) => mode === value) ?? null;

/** Whether the work is still going on without the person. */
export function finishActive(finish: PolarFinish | null | undefined): boolean {
    return finish?.status === "working" || finish?.status === "opened";
}

/** How much of the task the goal quotes; the rest is in the conversation. */
const TASK_QUOTED = 3_000;

const FINISHED =
    "Everything the task asks for is finished, checked by running its tests or build where there are any, and committed, with nothing left pending.";

/** The goal a task left on its own works toward. */
export function finishCondition(task: string): string {
    const asked = task.trim().slice(0, TASK_QUOTED);
    return asked ? `${FINISHED}\n\nThe task:\n${asked}` : FINISHED;
}

/** Whether a goal is the one Polaris wrote, which no person needs to read. */
export function isFinishCondition(condition: string): boolean {
    return condition.startsWith(FINISHED);
}

/** Whether the agent's last words say the work is done. */
export function saysDone(text: string): boolean {
    return text
        .trimEnd()
        .split("\n")
        .slice(-3)
        .some((line) => line.replace(/[*_`#.\s]+/g, " ").trim() === FINISH_DONE_MARK);
}

/** The pull request as GitHub has it when a merge is considered. */
export interface MergeFacts {
    state: "open" | "closed" | "merged" | null;
    draft: boolean;
    /** GitHub's own `mergeable_state`, any case. */
    mergeState: string;
    pending: number;
    failed: number;
    changesRequested: boolean;
    /** Review threads a person left open. */
    openThreads: number;
    /** Polaris's own reviewer is still reading this commit. */
    reviewing: boolean;
    /** The agent is on a turn, so more commits may come. */
    busy: boolean;
}

export type MergeStep = "merge" | "update" | "wait" | "merged" | "closed" | "protected" | "late";

/**
 * What to do with a finished task's pull request now. Merges only what is
 * green, settled and unopposed; everything else waits for the next change, or
 * stops once only a person can move it.
 */
export function mergeStep(
    finish: PolarFinish,
    facts: MergeFacts,
    deadline: number,
    now: number
): MergeStep {
    if (facts.state === "merged") return "merged";
    if (facts.state === "closed") return "closed";
    if (facts.state === null || facts.busy) return "wait";
    const ready =
        now - finish.at >= CHECKS_GRACE_MS &&
        facts.pending === 0 &&
        facts.failed === 0 &&
        !facts.draft &&
        !facts.changesRequested &&
        facts.openThreads === 0 &&
        !facts.reviewing;
    if (ready) {
        const state = facts.mergeState.trim().toUpperCase();
        if (state === "BEHIND") return now >= deadline ? "late" : "update";
        if (state === "CLEAN" || state === "HAS_HOOKS") return "merge";
        if (state === "BLOCKED" && now - finish.at >= BLOCKED_GRACE_MS) return "protected";
    }
    return now >= deadline ? "late" : "wait";
}
