/**
 * When an always-on agent wakes. A wake is queued (`wake`), claimed by exactly
 * one process (`claimRun`), run (`run-chat.ts` or `run-code.ts`) and settled
 * (`settleRun`). The minute's tick fires schedules and check-backs, picks up
 * what a restart left behind and starts what is queued.
 *
 * Every claim is a compare-and-set on the row it takes, so any number of
 * processes may tick. Server-only.
 */

import * as tell from "./notify";
import * as core from "@polaris/core";
import { dropRunThreads } from "./run-threads";
import { alwaysOnDb, type AgentRecord, type RunRecord } from "./db";
import { spentSince } from "./spend";
import {
    admitWake,
    byHand,
    FAILURES_BEFORE_PAUSE,
    INPUT_MAX,
    limitsOf,
    QUEUE_MAX,
    triggersOf,
    type Admission,
    type RunTrigger
} from "./shared";

/** How long a claim holds without a heartbeat. */
export const LEASE_MS = 2 * 60_000;
const BEAT_MS = 30_000;
/** A run is started again this many times after a restart, then given up. */
const MAX_ATTEMPTS = 2;
const TICK_TAKE = 50;
/** Queued runs looked through, so one agent's queue cannot hide the others'. */
const QUEUE_SCAN = 200;
/** Runs one process carries at once. */
const PROCESS_RUNS = 5;
/** History one agent keeps. */
const KEPT_RUNS = 200;
const DAY = 86_400_000;

const BY_HAND = ["message", "manual", "task"];

export interface Wake {
    agentId: string;
    /** Whose run it is. */
    userId: string;
    trigger: RunTrigger;
    input?: string;
    /** A thread to carry on in, for a message sent from a chat. */
    threadId?: string | null;
    /** The task this run was given. */
    taskId?: string | null;
    dedupeKey?: string | null;
}

export type WakeResult =
    | { runId: string }
    | { refused: "off" | "paused" | "runs" | "spend" | "full" | "duplicate" | "gone" };

/** The next firing of an agent's schedule after `after`, or null for none left. */
export function nextScheduled(triggers: unknown, after: Date): Date | null {
    const schedule = triggersOf(triggers).schedule;
    if (!schedule) return null;
    try {
        const next = core.nextCronRun(core.parseCron(schedule.cron), after, schedule.timezone);
        return next && schedule.until && next > new Date(schedule.until) ? null : next;
    } catch {
        return null;
    }
}

async function admission(agent: AgentRecord, trigger: RunTrigger, now: Date): Promise<Admission> {
    const db = alwaysOnDb();
    const limits = limitsOf(agent.limits);
    const since = new Date(now.getTime() - DAY);
    const automatic = {
        agentId: agent.id,
        trigger: { notIn: BY_HAND },
        status: { not: "skipped" }
    };
    const [runsToday, spentToday, last] = byHand(trigger)
        ? [0, 0, null]
        : await Promise.all([
              db.polarAgentRun.count({ where: { ...automatic, createdAt: { gte: since } } }),
              spentSince(agent, now),
              db.polarAgentRun.findFirst({
                  where: { ...automatic, startedAt: { not: null } },
                  orderBy: { startedAt: "desc" },
                  select: { startedAt: true }
              })
          ]);
    return admitWake({
        trigger,
        alwaysOn: agent.alwaysOn,
        paused: agent.paused,
        limits,
        runsToday,
        spentToday,
        lastAutomaticAt: last?.startedAt ?? null,
        now
    });
}

/** A day's limit reached: written on the agent once a day, whatever is refused
 *  afterwards, and its owner told that once. */
async function noteLimit(agent: AgentRecord, now: Date): Promise<void> {
    const first = await alwaysOnDb().polarAgent.updateMany({
        where: {
            id: agent.id,
            OR: [{ limitedAt: null }, { limitedAt: { lt: new Date(now.getTime() - DAY) } }]
        },
        data: { limitedAt: now }
    });
    if (first.count > 0) await tell.limited(agent);
}

/** Queue a wake. Access is the caller's to have checked. */
export async function wake(request: Wake, now = new Date()): Promise<WakeResult> {
    const db = alwaysOnDb();
    const agent = await db.polarAgent.findUnique({ where: { id: request.agentId } });
    if (!agent) return { refused: "gone" };
    const verdict = await admission(agent, request.trigger, now);
    if (!verdict.ok) {
        if (verdict.reason === "runs" || verdict.reason === "spend") await noteLimit(agent, now);
        return { refused: verdict.reason };
    }
    const input = (request.input ?? "").slice(0, INPUT_MAX);

    // Wakes nobody asked for by hand join the one already waiting.
    if (!byHand(request.trigger) && request.trigger !== "webhook") {
        const waiting = await db.polarAgentRun.findFirst({
            where: {
                agentId: agent.id,
                userId: request.userId,
                trigger: request.trigger,
                status: "queued"
            }
        });
        if (waiting) {
            if (input && !waiting.input.includes(input)) {
                await db.polarAgentRun.updateMany({
                    where: { id: waiting.id, status: "queued" },
                    data: { input: `${waiting.input}\n\n${input}`.trim().slice(0, INPUT_MAX) }
                });
            }
            return { runId: waiting.id };
        }
    }
    if (
        (await db.polarAgentRun.count({ where: { agentId: agent.id, status: "queued" } })) >=
        QUEUE_MAX
    ) {
        return { refused: "full" };
    }
    try {
        const run = await db.polarAgentRun.create({
            data: {
                agentId: agent.id,
                userId: request.userId,
                trigger: request.trigger,
                input,
                status: "queued",
                notBefore: verdict.notBefore,
                threadId: request.threadId ?? null,
                taskId: request.taskId ?? null,
                dedupeKey: request.dedupeKey ? `${agent.id}:${request.dedupeKey}` : null
            }
        });
        return { runId: run.id };
    } catch (error) {
        if ((error as { code?: string }).code === "P2002") return { refused: "duplicate" };
        throw error;
    }
}

/**
 * Take one queued run for this process. Unless the agent may run in parallel,
 * its own row is leased first, so two runs of it never go at once.
 */
export async function claimRun(run: RunRecord, now = new Date()): Promise<AgentRecord | null> {
    const db = alwaysOnDb();
    const agent = await db.polarAgent.findUnique({ where: { id: run.agentId } });
    if (!agent) return null;
    if (!byHand(run.trigger) && (agent.paused || !agent.alwaysOn)) {
        await db.polarAgentRun.updateMany({
            where: { id: run.id, status: "queued" },
            data: { status: "skipped", finishedAt: now }
        });
        return null;
    }
    // Asked again here: runs queued before the money was spent must not spend past it.
    const { spendPerDay } = limitsOf(agent.limits);
    if (!byHand(run.trigger) && spendPerDay > 0 && (await spentSince(agent, now)) >= spendPerDay) {
        await db.polarAgentRun.updateMany({
            where: { id: run.id, status: "queued" },
            data: { status: "skipped", finishedAt: now }
        });
        await noteLimit(agent, now);
        return null;
    }
    const until = new Date(now.getTime() + LEASE_MS);
    const alone = !limitsOf(agent.limits).parallel;
    if (alone) {
        const leased = await db.polarAgent.updateMany({
            where: { id: agent.id, OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] },
            data: { leaseUntil: until, leaseRunId: run.id }
        });
        if (leased.count === 0) return null;
        // A Code session goes on after its run stopped holding the lease.
        const busy = await db.polarAgentRun.count({
            where: { agentId: agent.id, status: "running" }
        });
        if (busy > 0) {
            await release(agent.id, run.id);
            return null;
        }
    }
    const claimed = await db.polarAgentRun.updateMany({
        where: { id: run.id, status: "queued" },
        data: { status: "running", startedAt: now, leaseUntil: until, attempts: run.attempts + 1 }
    });
    if (claimed.count === 0) {
        if (alone) await release(agent.id, run.id);
        return null;
    }
    return agent;
}

async function release(agentId: string, runId: string): Promise<void> {
    await alwaysOnDb().polarAgent.updateMany({
        where: { id: agentId, leaseRunId: runId },
        data: { leaseUntil: null, leaseRunId: null }
    });
}

export interface Outcome {
    ok: boolean;
    summary?: string;
    error?: string;
    costUsd?: number;
}

/** Close a running run once, count the failures in a row, and stop the agent
 *  after too many of them. */
export async function settleRun(runId: string, outcome: Outcome, now = new Date()): Promise<void> {
    const db = alwaysOnDb();
    const closed = await db.polarAgentRun.updateMany({
        where: { id: runId, status: "running" },
        data: {
            status: outcome.ok ? "done" : "failed",
            summary: (outcome.summary ?? "").slice(0, 500),
            error: outcome.ok ? null : (outcome.error ?? "").slice(0, 500),
            costUsd: outcome.costUsd ?? 0,
            leaseUntil: null,
            finishedAt: now
        }
    });
    if (closed.count === 0) return;
    const run = await db.polarAgentRun.findUnique({ where: { id: runId } });
    if (!run) return;
    await release(run.agentId, run.id);
    const agent = await db.polarAgent.findUnique({ where: { id: run.agentId } });
    if (!agent) return;
    // Only what the agent did by itself counts towards stopping it: somebody
    // else's failed message is theirs, not the agent's.
    if (run.userId === agent.ownerId) {
        const failures = outcome.ok ? 0 : agent.failures + 1;
        const stop = failures >= FAILURES_BEFORE_PAUSE && agent.alwaysOn && !agent.paused;
        await db.polarAgent.update({
            where: { id: agent.id },
            data: { failures, ...(stop ? { paused: true, pausedReason: "failures" } : {}) }
        });
        if (stop) await tell.stopped(agent);
    }
    if (!byHand(run.trigger)) await tell.finished(agent, run, outcome.ok);
    await prune(run.agentId);
}

async function prune(agentId: string): Promise<void> {
    const db = alwaysOnDb();
    const stale = await db.polarAgentRun.findMany({
        where: { agentId, status: { in: ["done", "failed", "skipped"] } },
        orderBy: { createdAt: "desc" },
        skip: KEPT_RUNS,
        take: 50,
        select: { id: true, userId: true, trigger: true, threadId: true }
    });
    if (stale.length === 0) return;
    await dropRunThreads(stale);
    await db.polarAgentRun.deleteMany({ where: { id: { in: stale.map((row) => row.id) } } });
}

/** What does the work of a claimed run. `alive` turns false when the run was
 *  taken away (reset, delete, stop), and the work should end. */
export type Execute = (
    agent: AgentRecord,
    run: RunRecord,
    signal: AbortSignal
) => Promise<Outcome | "later">;

const execute: Execute = async (agent, run, signal) => {
    if (agent.engine === "polar") return (await import("./run-chat")).runChat(agent, run, signal);
    return (await import("./run-code")).startCodeRun(agent, run);
};

let carrying = 0;

async function carry(agent: AgentRecord, run: RunRecord, work: Execute): Promise<void> {
    const db = alwaysOnDb();
    const stop = new AbortController();
    const beat = setInterval(() => {
        const until = new Date(Date.now() + LEASE_MS);
        void db.polarAgentRun
            .updateMany({ where: { id: run.id, status: "running" }, data: { leaseUntil: until } })
            .then(async ({ count }) => {
                if (count === 0) stop.abort();
                else
                    await db.polarAgent.updateMany({
                        where: { id: agent.id, leaseRunId: run.id },
                        data: { leaseUntil: until }
                    });
            })
            .catch(() => undefined);
    }, BEAT_MS);
    beat.unref?.();
    try {
        const outcome = await work(agent, run, stop.signal);
        // A Code session goes on by itself; `followCodeRuns` closes it.
        if (outcome === "later") {
            await db.polarAgentRun.updateMany({
                where: { id: run.id },
                data: { leaseUntil: null }
            });
            await release(agent.id, run.id);
            return;
        }
        await settleRun(run.id, outcome);
    } catch (error) {
        console.error(`polar: the run ${run.id} of an agent failed:`, error);
        await settleRun(run.id, { ok: false, error: "failed" });
    } finally {
        clearInterval(beat);
    }
}

/** Start what is queued and due. Returns once each is claimed; the work goes on. */
export async function startQueued(
    now = new Date(),
    work: Execute = execute
): Promise<Promise<void>[]> {
    const db = alwaysOnDb();
    const room = PROCESS_RUNS - carrying;
    if (room <= 0) return [];
    const queued = await db.polarAgentRun.findMany({
        where: { status: "queued", OR: [{ notBefore: null }, { notBefore: { lte: now } }] },
        orderBy: { createdAt: "asc" },
        take: QUEUE_SCAN
    });
    const started: Promise<void>[] = [];
    for (const run of queued) {
        if (started.length >= room) break;
        const agent = await claimRun(run, now);
        if (!agent) continue;
        carrying += 1;
        started.push(
            carry(
                agent,
                { ...run, attempts: run.attempts + 1, status: "running", startedAt: now },
                work
            ).finally(() => {
                carrying -= 1;
            })
        );
    }
    return started;
}

/** Runs whose process went away: back in the queue, or given up. A run that
 *  is a Code session has no lease and is left to `followCodeRuns`. */
export async function reapRuns(now = new Date()): Promise<void> {
    const db = alwaysOnDb();
    const lost = await db.polarAgentRun.findMany({
        where: { status: "running", leaseUntil: { lt: now } },
        take: TICK_TAKE
    });
    for (const run of lost) {
        if (run.sessionId) {
            await db.polarAgentRun.updateMany({
                where: { id: run.id, status: "running" },
                data: { leaseUntil: null }
            });
            await release(run.agentId, run.id);
            continue;
        }
        if (run.attempts >= MAX_ATTEMPTS) {
            await settleRun(run.id, { ok: false, error: "interrupted" }, now);
            continue;
        }
        const back = await db.polarAgentRun.updateMany({
            where: { id: run.id, status: "running", leaseUntil: run.leaseUntil },
            data: { status: "queued", leaseUntil: null }
        });
        if (back.count > 0) await release(run.agentId, run.id);
    }
}

async function fireDue(now: Date): Promise<void> {
    const db = alwaysOnDb();
    const due = await db.polarAgent.findMany({
        where: { alwaysOn: true, paused: false, nextRunAt: { lte: now } },
        orderBy: { nextRunAt: "asc" },
        take: TICK_TAKE
    });
    for (const agent of due) {
        // From now, so firings missed while nothing ticked collapse into one.
        const claimed = await db.polarAgent.updateMany({
            where: { id: agent.id, nextRunAt: agent.nextRunAt },
            data: { nextRunAt: nextScheduled(agent.triggers, now) }
        });
        if (claimed.count === 0) continue;
        await wake(
            {
                agentId: agent.id,
                userId: agent.ownerId,
                trigger: "schedule",
                input: triggersOf(agent.triggers).task
            },
            now
        );
    }
    // A look around, at most one a day each. The key makes it once even with
    // more than one process ticking.
    const lookers = await db.polarAgent.findMany({
        where: {
            alwaysOn: true,
            paused: false,
            engine: "polar",
            triggers: { path: ["lookAround"], equals: true },
            runs: { none: { trigger: "look", createdAt: { gte: new Date(now.getTime() - DAY) } } }
        },
        take: TICK_TAKE
    });
    for (const agent of lookers) {
        if (!triggersOf(agent.triggers).lookAround) continue;
        await wake(
            {
                agentId: agent.id,
                userId: agent.ownerId,
                trigger: "look",
                dedupeKey: `look:${now.toISOString().slice(0, 10)}`
            },
            now
        );
    }
    const back = await db.polarAgent.findMany({
        where: { alwaysOn: true, paused: false, checkBackAt: { lte: now } },
        take: TICK_TAKE
    });
    for (const agent of back) {
        const claimed = await db.polarAgent.updateMany({
            where: { id: agent.id, checkBackAt: agent.checkBackAt },
            data: { checkBackAt: null, checkBackNote: null }
        });
        if (claimed.count === 0) continue;
        await wake(
            {
                agentId: agent.id,
                userId: agent.ownerId,
                trigger: "check",
                input: agent.checkBackNote ?? ""
            },
            now
        );
    }
}

/** The minute's work. */
export async function tickAlwaysOn(now = new Date()): Promise<void> {
    await reapRuns(now);
    await (await import("./run-code")).followCodeRuns(now);
    await fireDue(now);
    await startQueued(now);
}

/** Start queued work now rather than at the next minute. */
export function kickAlwaysOn(): void {
    void startQueued().catch((error: unknown) =>
        console.error("polar: could not start a queued agent run:", error)
    );
}
