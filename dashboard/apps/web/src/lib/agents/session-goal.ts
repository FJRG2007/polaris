/**
 * A Code session's `/goal`, the way a chat's works (`lib/polar/goals.ts`):
 * kept on the session row, judged by the person's helper model after each turn
 * the agent finishes (the `turn.end` hook, `api/agents/sessions/[id]/events`),
 * and, while not met, sent back to the agent as its next prompt through the
 * same path a typed one takes.
 *
 * A judgment is saved only over the goal and turn it judged, so a goal
 * cleared or replaced while it was judged is never brought back, and a turn
 * reported twice is judged into the goal once.
 *
 * Server-only.
 */

import { randomUUID } from "node:crypto";
import { prisma, Prisma } from "@polaris/db";
import { PLAIN_TURN } from "@/lib/polar/automatic";
import { automaticChoice } from "@/lib/polar/shared";
import { resolvePolarModel } from "@/lib/polar/models";
import { polarPreferences } from "@/lib/polar/preferences";
import { polarHelperModel } from "@/lib/polar/helper-model";
import { finishActive, saysDone, type FinishMode } from "@/lib/polar/finish";
import { promptSession } from "@/lib/agents/session-runtime";
import { judgeGoalTranscript } from "@/lib/polar/goal-service";
import { addSessionMessage } from "@/lib/agents/session-service";
import { syncSessionHistorySoon } from "@/lib/agents/session-history";
import { sessionLimitRefusal } from "@/lib/agents/agent-usage-limits";
import {
    sessionGoalTranscript,
    sessionTurnOutcome,
    type GoalLine
} from "@/lib/agents/session-goal-text";
import {
    continuationText,
    continuesAfter,
    WAIT_HINT,
    editGoal,
    wakeGoal,
    pauseGoal,
    parseWait,
    resumeGoal,
    goalAfterTurn,
    newGoal,
    readGoal,
    type GoalJudgement,
    type PolarGoal
} from "@/lib/polar/goals";

/** How many of the newest stored lines the judge reads. */
const LINES_READ = 120;

export async function sessionGoal(sessionId: string): Promise<PolarGoal | null> {
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { goal: true }
    });
    return readGoal(row?.goal);
}

/** Sets the session's goal, replacing any it had. A session left to finish on
 *  its own stays so with its new goal, unless `finish` says otherwise. Access
 *  is checked by the caller. */
export async function setSessionGoal(
    sessionId: string,
    condition: string,
    now = Date.now(),
    finish?: FinishMode | null
): Promise<PolarGoal> {
    const before = finish === undefined ? (await sessionGoal(sessionId))?.finish : null;
    const spent = await sessionSpent(sessionId);
    const goal: PolarGoal = {
        ...newGoal(randomUUID(), condition, now, finish ?? (before && finishActive(before) ? before.mode : null)),
        baseTokens: spent.tokens,
        baseCost: spent.costUsd
    };
    await prisma.agentSession.update({
        where: { id: sessionId },
        data: { goal: goal as unknown as Prisma.InputJsonValue, goalWakeAt: null },
        select: { id: true }
    });
    return goal;
}

/** Removes the session's goal; the one removed, or null when there was none. */
export async function clearSessionGoal(sessionId: string): Promise<PolarGoal | null> {
    const goal = await sessionGoal(sessionId);
    if (!goal) return null;
    await prisma.agentSession.updateMany({ where: { id: sessionId }, data: { goal: Prisma.DbNull, goalWakeAt: null } });
    return goal;
}

/** Writes `next` only while the session still holds the goal at the turn it came from. */
async function saveJudged(sessionId: string, from: PolarGoal, next: PolarGoal): Promise<boolean> {
    const { count } = await prisma.agentSession.updateMany({
        where: {
            id: sessionId,
            AND: [
                { goal: { path: ["id"], equals: from.id } },
                { goal: { path: ["turns"], equals: from.turns } }
            ]
        },
        data: { goal: next as unknown as Prisma.InputJsonValue, goalWakeAt: wakeAt(next, Date.now()) }
    });
    return count > 0;
}

/** When a resting goal is next looked at: its time, or soon while checks run. */
function wakeAt(goal: PolarGoal, now: number): Date | null {
    const waiting = goal.status === "active" && !goal.pausedAt ? goal.waiting : null;
    if (!waiting?.until) return null;
    return new Date(waiting.for === "checks" ? Math.min(waiting.until, now + CHECKS_LOOK_MS) : waiting.until);
}

/** What the session's transcript says it has spent. */
async function sessionSpent(sessionId: string): Promise<{ tokens: number; costUsd: number }> {
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { tokensIn: true, tokensOut: true, costUsd: true }
    });
    return { tokens: (row?.tokensIn ?? 0) + (row?.tokensOut ?? 0), costUsd: row?.costUsd ?? 0 };
}

/** The judge for this person: their helper pick, else Automatic's fastest. */
async function judge(
    userId: string,
    condition: string,
    transcript: string
): Promise<GoalJudgement> {
    const fallback = await resolvePolarModel(userId, automaticChoice("fast"), PLAIN_TURN);
    // No model this person may use: the goal waits as unchecked.
    if (typeof fallback === "string") return null;
    const settings = await polarPreferences(userId).catch(() => null);
    const helper = await polarHelperModel(userId, fallback, settings?.helperModel ?? null);
    return judgeGoalTranscript(userId, null, condition, transcript, helper);
}

/** What the agent said itself, for work left on its own that no model could
 *  judge: waiting for a person there would lose the night. */
export function selfJudged(goal: PolarGoal, lines: readonly GoalLine[]): GoalJudgement {
    if (!goal.finish) return null;
    const last = lines
        .filter((line) => line.role === "agent" && line.kind === "text" && line.body.trim())
        .at(-1);
    return { verdict: last && saysDone(last.body) ? "met" : "not_met", reason: "" };
}

export interface SessionGoalPorts {
    judge: typeof judge;
    prompt: (sessionId: string, text: string, authorId: string) => Promise<void>;
    sync: (sessionId: string) => Promise<unknown>;
    /** Whether a token ceiling keeps this person's session from going on. */
    spent: (ownerId: string, repoId: string | null) => Promise<boolean>;
    now: () => number;
}

const PORTS: SessionGoalPorts = {
    judge,
    prompt: async (sessionId, text, authorId) => {
        await addSessionMessage(sessionId, "user", text, authorId);
        await promptSession(sessionId, text);
    },
    sync: (sessionId) => syncSessionHistorySoon(sessionId),
    spent: async (ownerId, repoId) => (await sessionLimitRefusal(ownerId, repoId)) !== null,
    now: Date.now
};

/** The goal resting, when the agent's last words asked to wait. */
function restedOn(goal: PolarGoal, lines: readonly GoalLine[], now: number): PolarGoal {
    if (goal.status !== "active" || goal.verdict === "met") return goal;
    const last = lines.filter((line) => line.role === "agent" && line.kind === "text" && line.body.trim()).at(-1);
    const asked = last ? parseWait(last.body, now) : null;
    // Left on its own, there is nobody whose answer would come.
    const waiting = goal.finish && asked?.for === "answer" ? null : asked;
    // A turn that ends in a wait did what it could: it is not an idle one.
    return waiting ? { ...goal, waiting, idle: 0, verdict: "not_met" } : goal;
}

/** The goal with what it has cost since it was set. */
async function counted(sessionId: string, goal: PolarGoal): Promise<PolarGoal> {
    if (goal.baseTokens === undefined) return goal;
    const spent = await sessionSpent(sessionId);
    return {
        ...goal,
        tokens: Math.max(0, spent.tokens - goal.baseTokens),
        costUsd: Math.max(0, spent.costUsd - (goal.baseCost ?? 0))
    };
}

/** Writes a change a person or the clock made, over the goal it was made to. */
async function saveChanged(sessionId: string, next: PolarGoal, now: number): Promise<boolean> {
    const { count } = await prisma.agentSession.updateMany({
        where: { id: sessionId, goal: { path: ["id"], equals: next.id } },
        data: { goal: next as unknown as Prisma.InputJsonValue, goalWakeAt: wakeAt(next, now) }
    });
    return count > 0;
}

/** Holds, resumes or rewrites a session's goal. Access is checked by the caller. */
export async function changeSessionGoal(
    sessionId: string,
    change: { action: "pause" } | { action: "resume" } | { action: "edit"; condition: string },
    now = Date.now()
): Promise<PolarGoal | null> {
    const goal = await sessionGoal(sessionId);
    if (!goal || goal.status !== "active") return null;
    const next =
        change.action === "pause"
            ? pauseGoal(goal, now)
            : change.action === "resume"
              ? resumeGoal(goal, now)
              : editGoal(goal, change.condition);
    return (await saveChanged(sessionId, next, now)) ? next : null;
}

/** The goal's next turn, sent outside the end of one: after a failure, a
 *  restart or a turn that hung. */
export async function sendGoalTurn(
    sessionId: string,
    ownerId: string,
    goal: PolarGoal
): Promise<void> {
    await PORTS.prompt(sessionId, `${continuationText(goal)}\n\n${WAIT_HINT}`, ownerId);
}

/** How often a goal waiting on checks looks at them. */
const CHECKS_LOOK_MS = 2 * 60_000;

/**
 * The clock's part of a resting goal: wake those whose time came or whose
 * checks finished. Kept on the session row, so a restart of Polaris loses
 * nothing. The message is delivered as the person who started the session,
 * through the check a scheduled task's message takes.
 */
export async function tickGoalWaits(now = Date.now()): Promise<number> {
    const due = await prisma.agentSession.findMany({
        where: { goalWakeAt: { lte: new Date(now) } },
        orderBy: { goalWakeAt: "asc" },
        take: 50,
        select: { id: true, goal: true, goalWakeAt: true, startedById: true }
    });
    let woken = 0;
    for (const row of due) {
        const claimed = await prisma.agentSession.updateMany({
            where: { id: row.id, goalWakeAt: row.goalWakeAt },
            data: { goalWakeAt: null }
        });
        const goal = readGoal(row.goal);
        if (claimed.count === 0 || !row.startedById || !goal?.waiting || goal.pausedAt) continue;
        if (goal.status !== "active") continue;
        try {
            if (goal.waiting.for === "checks" && now < (goal.waiting.until ?? 0)) {
                const facts = await prisma.sessionPullFacts.findFirst({
                    where: { sessionId: row.id },
                    orderBy: { number: "desc" },
                    select: { checks: true }
                });
                if (!facts || facts.checks === "pending" || now < goal.waiting.since + CHECKS_LOOK_MS) {
                    await prisma.agentSession.updateMany({
                        where: { id: row.id, goalWakeAt: null },
                        data: { goalWakeAt: wakeAt(goal, now) }
                    });
                    continue;
                }
            }
            // Asked again now: a permission taken away since wakes nothing.
            const { ownerMayRun } = await import("@/lib/agents/schedule-events");
            if (!(await ownerMayRun(row.startedById))) continue;
            const next = wakeGoal(goal, now);
            if (!(await saveChanged(row.id, next, now))) continue;
            const { deliverIntoSession } = await import("@/lib/agents/session-deliver");
            await deliverIntoSession(row.id, row.startedById, `${continuationText(next)}\n\n${WAIT_HINT}`);
            woken += 1;
        } catch (error) {
            console.error(`[agent-session] ${row.id}: could not wake its goal`, error);
        }
    }
    return woken;
}

/**
 * After a turn ends: judge the goal against what the session shows, save the
 * judgment, and send the next turn while it is not met. Returns the goal as
 * saved, or null when nothing was judged. Best effort: never throws.
 */
export async function judgeSessionGoal(
    sessionId: string,
    ports: SessionGoalPorts = PORTS
): Promise<PolarGoal | null> {
    try {
        const row = await prisma.agentSession.findUnique({
            where: { id: sessionId },
            select: {
                goal: true,
                state: true,
                startedById: true,
                repoId: true,
                linesAdded: true,
                linesRemoved: true
            }
        });
        const goal = readGoal(row?.goal);
        // A session with nobody behind it has no helper model to judge with.
        if (!row?.startedById || !goal || goal.status !== "active") return null;
        const owner = row.startedById;
        // The answer that ended the turn has to be stored before it is read.
        await ports.sync(sessionId).catch(() => undefined);
        const newest = await prisma.agentSessionMessage.findMany({
            where: { sessionId, kind: { not: "thinking" } },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: LINES_READ,
            select: { role: true, kind: true, subject: true, body: true }
        });
        const lines = newest.reverse();
        const outcome = {
            ...sessionTurnOutcome(lines, row.state === "waiting"),
            ...(typeof row.linesAdded === "number"
                ? { lines: `+${row.linesAdded} -${row.linesRemoved ?? 0}` }
                : {})
        };
        // Nothing to judge (waits on a person, or was stopped): nothing changes.
        if (!goalAfterTurn(goal, outcome, null, ports.now())) return null;
        const judgement =
            (await ports.judge(owner, goal.condition, sessionGoalTranscript(lines))) ??
            selfJudged(goal, lines);
        const judged = goalAfterTurn(goal, outcome, judgement, ports.now());
        // What happens at the end may have been changed while it was judged.
        const current = await sessionGoal(sessionId);
        // Held or rewritten while it was judged: the person's change stands.
        if (current?.id === goal.id && (current.pausedAt || current.condition !== goal.condition)) return null;
        const kept = judged && current?.id === goal.id && current.finish ? { ...judged, finish: current.finish } : judged;
        const rested = kept && restedOn(kept, lines, ports.now());
        // Nobody is asked for the turns in between, so each one checks the ceiling.
        const ended: PolarGoal | null =
            rested?.status === "active" && (await ports.spent(owner, row.repoId ?? null))
                ? { ...rested, status: "limit", verdict: "usage", reason: null, waiting: null, endedAt: ports.now() }
                : rested;
        const next = ended && (await counted(sessionId, ended));
        if (!next || !(await saveJudged(sessionId, goal, next))) return null;
        if (continuesAfter(next)) await ports.prompt(sessionId, `${continuationText(next)}\n\n${WAIT_HINT}`, owner);
        return next;
    } catch (error) {
        console.error(`[agent-session] ${sessionId}: could not judge the goal`, error);
        return null;
    }
}
