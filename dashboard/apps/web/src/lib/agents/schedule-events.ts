/**
 * Scheduled tasks started by an event. The apps already tell Polaris what
 * happens to them (`lib/automations/app-events.ts`); a task listening for one
 * has it held for a minute, so events close together start one run, and the
 * scheduler's minute fires what is due through the same path a timed task
 * takes.
 *
 * Permissions are the person's, asked when the event arrives and again when
 * the run starts. A task cannot set itself off: what its own sessions pushed
 * is ignored, a run waits while the last one works, and runs are limited per
 * task and per person.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import type { RunActor } from "@/lib/automations/types";
import { sessionCan, type SessionUser } from "@/lib/session";
import * as inputs from "@/lib/agents/session-schedule-input";
import { fireForEvents } from "@/lib/agents/session-schedules";

/** Tasks read at a time for one event, and due ones one tick fires. */
const LISTENERS_PAGE = 100;
const TICK_TAKE = 50;
const DAY_MS = 24 * 60 * 60_000;
const BUSY = ["queued", "starting", "running", "waiting"];

/** Whether the person is still here and may still start agent work. */
export async function ownerMayRun(userId: string): Promise<RunActor | null> {
    const owner = await prisma.user.findFirst({
        where: { id: userId, bannedAt: null, disabledAt: null },
        select: { id: true, isAdmin: true }
    });
    if (!owner) return null;
    const user: SessionUser = { ...owner, email: "", name: "", sessionId: "" };
    return (await sessionCan(user, "agents.manage").catch(() => false)) ? owner : null;
}

export async function anyScheduleListening(name: string): Promise<boolean> {
    const found = await prisma.agentSessionSchedule.findFirst({
        where: { enabled: true, eventNames: { has: name } },
        select: { id: true }
    });
    return found !== null;
}

/** Whether this is something a session of this task pushed itself. */
async function ownWork(scheduleId: string, data: Record<string, unknown>): Promise<boolean> {
    if (typeof data.branch !== "string" || !data.branch) return false;
    const runs = await prisma.agentSessionScheduleRun.findMany({
        where: { scheduleId, sessionId: { not: null } },
        orderBy: { createdAt: "desc" },
        take: inputs.SCHEDULE_HISTORY_SHOWN,
        select: { sessionId: true }
    });
    if (runs.length === 0) return false;
    const pushed = await prisma.agentSession.findFirst({
        where: { id: { in: runs.map((run) => run.sessionId!) }, branch: data.branch },
        select: { id: true }
    });
    return pushed !== null;
}

/** Hold one event for one task, when it waits for it and its owner may receive it. */
async function holdFor(
    row: { id: string; createdById: string; events: unknown },
    name: string,
    data: Record<string, unknown>,
    options: { key: string; mayReceive: (actor: RunActor) => Promise<boolean> },
    now: Date
): Promise<boolean> {
    const triggers = inputs.readEventTriggers(row.events);
    if (!triggers.some((trigger) => inputs.triggerMatches(trigger, name, data, row.createdById))) return false;
    const owner = await ownerMayRun(row.createdById);
    if (!owner || !(await options.mayReceive(owner).catch(() => false))) return false;
    if (await ownWork(row.id, data)) return false;
    const waiting = await prisma.agentSessionScheduleEvent.count({ where: { scheduleId: row.id } });
    if (waiting >= inputs.EVENTS_HELD_MAX) return false;
    const added = await prisma.agentSessionScheduleEvent.createMany({
        data: [{ scheduleId: row.id, key: `${name}:${options.key}`, text: inputs.eventLine(name, data) }],
        skipDuplicates: true
    });
    if (added.count === 0) return false;
    await prisma.agentSessionSchedule.updateMany({
        where: { id: row.id, pendingAt: null },
        data: { pendingAt: new Date(now.getTime() + inputs.EVENT_BATCH_MS) }
    });
    return true;
}

/** Hold one event for every task waiting for it whose owner may receive it. */
export async function wakeSchedulesForEvent(
    name: string,
    data: Record<string, unknown>,
    options: { key: string; mayReceive: (actor: RunActor) => Promise<boolean> },
    now = new Date()
): Promise<number> {
    let held = 0;
    let after: string | null = null;
    for (;;) {
        const rows: { id: string; createdById: string; events: unknown }[] =
            await prisma.agentSessionSchedule.findMany({
                where: { enabled: true, eventNames: { has: name }, ...(after ? { id: { gt: after } } : {}) },
                orderBy: { id: "asc" },
                take: LISTENERS_PAGE,
                select: { id: true, createdById: true, events: true }
            });
        for (const row of rows) if (await holdFor(row, name, data, options, now)) held += 1;
        if (rows.length < LISTENERS_PAGE) return held;
        after = rows.at(-1)!.id;
    }
}

/** The scheduler's minute for events: one run per task whose events are due. */
export async function tickScheduleEvents(now = new Date()): Promise<number> {
    const due = await prisma.agentSessionSchedule.findMany({
        where: { enabled: true, pendingAt: { lte: now } },
        orderBy: { pendingAt: "asc" },
        take: TICK_TAKE,
        select: {
            id: true,
            createdById: true,
            pendingAt: true,
            lastRunAt: true,
            lastSessionId: true,
            targetSessionId: true
        }
    });
    let started = 0;
    for (const row of due) {
        /** Looks again later, keeping what is held. */
        const later = (at: number) =>
            prisma.agentSessionSchedule.updateMany({
                where: { id: row.id, pendingAt: row.pendingAt },
                data: { pendingAt: new Date(at) }
            });
        const soonest = (row.lastRunAt?.getTime() ?? 0) + inputs.EVENT_GAP_MS;
        if (soonest > now.getTime()) {
            await later(soonest);
            continue;
        }
        // Into one session, a message queues behind its turn; a fresh session
        // waits until the last one has finished working.
        if (!row.targetSessionId && row.lastSessionId) {
            const last = await prisma.agentSession.findUnique({
                where: { id: row.lastSessionId },
                select: { state: true }
            });
            if (last && BUSY.includes(last.state)) {
                await later(now.getTime() + inputs.EVENT_BATCH_MS);
                continue;
            }
        }
        const since = new Date(now.getTime() - DAY_MS);
        const [ofTask, ofPerson] = await Promise.all([
            prisma.agentSessionScheduleRun.count({
                where: { scheduleId: row.id, trigger: "event", createdAt: { gte: since } }
            }),
            prisma.agentSessionScheduleRun.count({
                where: { schedule: { createdById: row.createdById }, trigger: "event", createdAt: { gte: since } }
            })
        ]);
        if (ofTask >= inputs.EVENT_RUNS_PER_TASK_DAY || ofPerson >= inputs.EVENT_RUNS_PER_PERSON_DAY) {
            await later(now.getTime() + 60 * inputs.EVENT_BATCH_MS);
            continue;
        }
        const claimed = await prisma.agentSessionSchedule.updateMany({
            where: { id: row.id, pendingAt: row.pendingAt },
            data: { pendingAt: null, lastRunAt: now }
        });
        if (claimed.count === 0) continue;
        const events = await prisma.agentSessionScheduleEvent.findMany({
            where: { scheduleId: row.id },
            orderBy: { createdAt: "asc" },
            take: inputs.EVENTS_HELD_MAX,
            select: { id: true, text: true }
        });
        if (events.length === 0) continue;
        await prisma.agentSessionScheduleEvent.deleteMany({
            where: { id: { in: events.map((event) => event.id) } }
        });
        // Asked again now: a permission taken away since the event starts nothing.
        if (!(await ownerMayRun(row.createdById))) continue;
        try {
            if (
                await fireForEvents(
                    row.id,
                    events.map((event) => event.text),
                    now
                )
            )
                started += 1;
        } catch (error) {
            console.error(`[agent-schedule] ${row.id}: could not start for its events`, error);
        }
    }
    return started;
}
