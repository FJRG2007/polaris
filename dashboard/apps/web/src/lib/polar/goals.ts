/**
 * `/goal`: a finish condition Polar keeps working toward across turns, the way
 * Claude Code's /goal does (https://code.claude.com/docs/en/goal). After each
 * turn a model that does not do the work judges the condition against what
 * the conversation shows: not met yet starts another turn with its reason as
 * guidance, met or impossible ends the goal. One goal per chat; a new one
 * replaces it. `/goal` alone shows it, `/goal clear` (or stop, off, reset,
 * none, cancel) removes it.
 *
 * Where Polaris differs: the turn and time limits are enforced by the server
 * and shown, instead of living in the condition's own words, and a run of
 * turns with no tool use pauses the goal rather than clearing it, as Claude
 * Code does. A goal never approves anything: a turn waiting on an approval is
 * not judged, and the next one waits for the person.
 *
 * Shared by the screen and the server: no server-only imports here.
 */

import { z } from "zod";
import type { UIMessage } from "ai";
import * as finishes from "@/lib/polar/finish";

/** Longest condition, as Claude Code allows. */
export const GOAL_CONDITION_MAX = 4000;
/** Most turns one goal may take, the first one included. */
export const GOAL_TURNS_MAX = 20;
/** Longest one goal may run, from when it was set. */
export const GOAL_MINUTES_MAX = 60;
/** Turns in a row with no tool use before the goal waits for the person. */
export const GOAL_IDLE_MAX = 3;
/** Turns in a row that left the work's line counts as they were before work
 *  left on its own is taken to be going round in circles. */
export const GOAL_STILL_MAX = 40;
/** Longest reason kept from the judge. */
export const GOAL_REASON_MAX = 400;

/** The answer part each judgment is written into. */
export const GOAL_PART = "data-polar-goal";

/** Words after `/goal` that clear it rather than set a goal by that name. */
export const GOAL_CLEAR_WORDS = ["clear", "stop", "off", "reset", "none", "cancel"] as const;

/**
 * How the newest judgment went. `not_met` is the only one that starts the
 * next turn; `usage` ends it at a token ceiling an administrator set; `idle`
 * (no tool use for a while) and `unchecked` (the judge could
 * not answer) leave the goal set and wait for the person.
 */
export const GOAL_VERDICTS = [
    "not_met",
    "met",
    "impossible",
    "limit",
    "usage",
    "idle",
    "unchecked"
] as const;
export type GoalVerdict = (typeof GOAL_VERDICTS)[number];

/** `active` until the goal is met, judged impossible, or out of turns or time. */
export const GOAL_STATUSES = ["active", "met", "impossible", "limit"] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

export const polarGoalSchema = z.object({
    id: z.string().min(1).max(64),
    condition: z.string().min(1).max(GOAL_CONDITION_MAX),
    status: z.enum(GOAL_STATUSES),
    /** Turns judged so far. */
    turns: z.number().int().min(0),
    maxTurns: z.number().int().min(1),
    /** Turns in a row that used no tool. */
    idle: z.number().int().min(0),
    /** The work's line counts after the last turn, and the turns they have not
     *  changed for (a Code session left to finish on its own only). */
    still: z.object({ mark: z.string().max(40), turns: z.number().int().min(0) }).nullish(),
    tokens: z.number().int().min(0),
    startedAt: z.number().int().min(0),
    /** When the time limit runs out, as epoch milliseconds. */
    deadline: z.number().int().min(0),
    /** When it stopped being active; null while it is. */
    endedAt: z.number().int().min(0).nullable(),
    verdict: z.enum(GOAL_VERDICTS).nullable(),
    reason: z.string().max(GOAL_REASON_MAX).nullable(),
    /** What a Code task does with its result when left to finish on its own
     *  (`lib/polar/finish.ts`); absent when the person is there. */
    finish: finishes.finishSchema.nullish(),
    /** Held by the person: nothing is judged or sent until they resume it. */
    pausedAt: z.number().int().min(0).nullish(),
    /** Resting until something happens, at no cost (a Code session only). */
    waiting: z
        .object({
            for: z.enum(["time", "checks", "answer"]),
            since: z.number().int().min(0),
            /** When it wakes, or gives up waiting; null waits for a message. */
            until: z.number().int().min(0).nullable()
        })
        .nullish(),
    /** What the session had spent when the goal was set, and since. */
    baseTokens: z.number().int().min(0).optional(),
    baseCost: z.number().min(0).optional(),
    costUsd: z.number().min(0).optional()
});
export type PolarGoal = z.infer<typeof polarGoalSchema>;

/** The stored goal, or null for none or a value that no longer parses. */
export function readGoal(value: unknown): PolarGoal | null {
    const parsed = polarGoalSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

/** A goal just set. One left to finish on its own gets a night, not an hour. */
export function newGoal(
    id: string,
    condition: string,
    now: number,
    finish: finishes.FinishMode | null = null
): PolarGoal {
    return {
        id,
        condition,
        status: "active",
        turns: 0,
        maxTurns: finish ? finishes.FINISH_TURNS_MAX : GOAL_TURNS_MAX,
        idle: 0,
        tokens: 0,
        startedAt: now,
        deadline: now + (finish ? finishes.FINISH_MINUTES_MAX : GOAL_MINUTES_MAX) * 60_000,
        endedAt: null,
        verdict: null,
        reason: null,
        ...(finish ? { finish: finishes.newFinish(finish, now) } : {})
    };
}

/** What `/goal` was asked to do. */
export type GoalCommand =
    | { kind: "show" }
    | { kind: "clear" }
    | { kind: "set"; condition: string }
    | { kind: "too_long" };

/** Reads what follows `/goal`. */
export function parseGoalCommand(rest: string): GoalCommand {
    const condition = rest.trim();
    if (!condition) return { kind: "show" };
    if ((GOAL_CLEAR_WORDS as readonly string[]).includes(condition.toLowerCase())) {
        return { kind: "clear" };
    }
    if (condition.length > GOAL_CONDITION_MAX) return { kind: "too_long" };
    return { kind: "set", condition };
}

/**
 * Why a message was sent, on a goal: the one that set it (its text is the
 * condition and the first directive), one the goal sent itself after a
 * not-met judgment, or one the person sent with Continue on a paused goal.
 */
export const GOAL_TURNS = ["set", "continue", "resume"] as const;
export type GoalTurn = (typeof GOAL_TURNS)[number];
const goalTurnSchema = z.object({ goal: z.enum(GOAL_TURNS) });

export function goalTurnOf(message: UIMessage | undefined): GoalTurn | null {
    if (message?.role !== "user") return null;
    const parsed = goalTurnSchema.safeParse(message.metadata);
    return parsed.success ? parsed.data.goal : null;
}

/** The judgment an answer carries, the newest when it has more than one. */
export function goalPartOf(message: UIMessage | undefined): PolarGoal | null {
    const part = [...(message?.parts ?? [])].reverse().find((entry) => entry.type === GOAL_PART);
    return part && "data" in part ? readGoal(part.data) : null;
}

/** Whether this judgment starts the next turn on its own. */
export function continuesAfter(goal: PolarGoal): boolean {
    return goal.status === "active" && goal.verdict === "not_met" && !goal.pausedAt && !goal.waiting;
}

/** Whether a goal may take another turn now: active, with turns and time left. */
export function goalHasRoom(goal: PolarGoal, now: number): boolean {
    return goal.status === "active" && !goal.pausedAt && goal.turns < goal.maxTurns && now < goal.deadline;
}

/** The message a goal sends itself to keep going. */
export function continuationText(goal: PolarGoal): string {
    return [
        `Keep working toward the goal: ${goal.condition}`,
        goal.reason ? `Not met yet: ${goal.reason}` : null,
        `Turn ${goal.turns + 1}${goal.finish ? "" : ` of ${goal.maxTurns}`}. Show the evidence that the condition holds once it does.`,
        goal.finish
            ? `Nobody is there to answer: decide what is open yourself. Once everything is done, checked and committed, end with a line saying only ${finishes.FINISH_DONE_MARK}.`
            : null
    ]
        .filter(Boolean)
        .join("\n\n");
}

/** What one finished turn showed, as the judge and the counters need it. */
export interface GoalTurnOutcome {
    /** A tool call is waiting for the person's approval. */
    awaitingApproval: boolean;
    /** The turn failed or was stopped before it finished. */
    interrupted: boolean;
    usedTools: boolean;
    tokens: number;
    /** The lines the work adds and removes so far, when they are counted. */
    lines?: string;
}

/** The judge's answer for one turn; null when it could not give one. */
export type GoalJudgement = { verdict: "met" | "not_met" | "impossible"; reason: string } | null;

/**
 * The goal after a turn: null when the turn is not judged (it waits on an
 * approval or did not finish), so nothing changes and nothing continues.
 */
export function goalAfterTurn(
    goal: PolarGoal,
    outcome: GoalTurnOutcome,
    judgement: GoalJudgement,
    now: number
): PolarGoal | null {
    if (goal.status !== "active" || goal.pausedAt || outcome.awaitingApproval || outcome.interrupted) return null;
    const counted: PolarGoal = {
        ...goal,
        ...(goal.finish && outcome.lines !== undefined
            ? {
                  still: {
                      mark: outcome.lines,
                      turns: goal.still?.mark === outcome.lines ? goal.still.turns + 1 : 0
                  }
              }
            : {}),
        // A turn ran, so whatever it was resting for is over.
        waiting: null,
        turns: goal.turns + 1,
        idle: outcome.usedTools ? 0 : goal.idle + 1,
        tokens: goal.tokens + Math.max(0, Math.round(outcome.tokens))
    };
    const end = (
        status: Exclude<GoalStatus, "active">,
        verdict: GoalVerdict,
        reason: string | null
    ) => ({
        ...counted,
        status,
        verdict,
        reason,
        endedAt: now
    });
    if (judgement?.verdict === "met") return end("met", "met", judgement.reason);
    if (judgement?.verdict === "impossible")
        return end("impossible", "impossible", judgement.reason);
    const reason = judgement?.reason ?? null;
    if (counted.turns >= counted.maxTurns || now >= counted.deadline) {
        return end("limit", "limit", reason);
    }
    if (!judgement) return { ...counted, verdict: "unchecked", reason: null };
    if (counted.idle >= GOAL_IDLE_MAX || (counted.still?.turns ?? 0) >= GOAL_STILL_MAX)
        return { ...counted, verdict: "idle", reason };
    return { ...counted, verdict: "not_met", reason };
}

/** The longest a goal rests before it is woken to look for itself. */
export const GOAL_WAIT_MAX_MS = 7 * 24 * 60 * 60_000;
/** How long checks are waited for before the agent is asked to look. */
export const GOAL_CHECKS_MAX_MS = 60 * 60_000;

/** What a Code session is told about resting. */
export const WAIT_HINT =
    "If you can only go on after a build, a date or an answer, end with a line saying only `WAIT 30m` (or hours `h`, days `d`), `WAIT UNTIL <ISO 8601 time>`, `WAIT FOR CHECKS` or `WAIT FOR ANSWER`, and stop. You will be woken when it happens.";

/** What the agent asked to wait for in its last line, or null. Pure. */
export function parseWait(text: string, now: number): PolarGoal["waiting"] {
    const last = (text.trim().split(/\r?\n/).at(-1) ?? "").replace(/[*_`]/g, "").trim().replace(/\.$/, "");
    const until = (at: number) => ({
        for: "time" as const,
        since: now,
        until: Math.min(Math.max(at, now + 60_000), now + GOAL_WAIT_MAX_MS)
    });
    const span = /^WAIT (\d{1,5}) ?(m|h|d)$/i.exec(last);
    if (span) {
        const unit = { m: 60_000, h: 3_600_000, d: 86_400_000 }[span[2]!.toLowerCase() as "m" | "h" | "d"];
        return until(now + Number(span[1]) * unit);
    }
    const date = /^WAIT UNTIL (\d{4}-\d{2}-\d{2}T[0-9:.]+(?:Z|[+-]\d{2}:?\d{2}))$/i.exec(last);
    if (date) {
        const at = Date.parse(date[1]!);
        return Number.isNaN(at) ? null : until(at);
    }
    if (/^WAIT FOR CHECKS$/i.test(last)) return { for: "checks", since: now, until: now + GOAL_CHECKS_MAX_MS };
    if (/^WAIT FOR ANSWER$/i.test(last)) return { for: "answer", since: now, until: null };
    return null;
}

/** Time spent held or resting does not count against the goal's clock. */
function extended(goal: PolarGoal, since: number, now: number): number {
    return goal.deadline + Math.max(0, now - since);
}

export function pauseGoal(goal: PolarGoal, now: number): PolarGoal {
    if (goal.status !== "active" || goal.pausedAt) return goal;
    return { ...goal, pausedAt: now };
}

export function resumeGoal(goal: PolarGoal, now: number): PolarGoal {
    if (goal.status !== "active" || !goal.pausedAt) return goal;
    return { ...goal, pausedAt: null, waiting: null, idle: 0, deadline: extended(goal, goal.pausedAt, now) };
}

/** Stops resting, its time off the clock. */
export function wakeGoal(goal: PolarGoal, now: number): PolarGoal {
    if (!goal.waiting) return goal;
    return { ...goal, waiting: null, idle: 0, deadline: extended(goal, goal.waiting.since, now) };
}

/** A new condition for the same goal: its turns and cost carry on. */
export function editGoal(goal: PolarGoal, condition: string): PolarGoal {
    return { ...goal, condition, verdict: null, reason: null, idle: 0 };
}
