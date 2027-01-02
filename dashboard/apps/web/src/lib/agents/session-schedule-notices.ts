/**
 * Telling a person how their scheduled task went: once the turn a firing
 * asked for has finished (or failed), and at once when a firing could not run
 * at all. On the bell and their devices, in their own language - there is no
 * request to take one from (`wordsFor`).
 *
 * A firing is finished by the first turn end after its own prompt reached the
 * agent: a `prompt` event at or after the firing's moment. A firing queued
 * behind a running turn is therefore not finished by that turn's end, which
 * came before its message was sent. Each firing is claimed once
 * (`finishedAt` set where it was still null), so two hook posts never notify
 * twice. Nothing here throws at its caller.
 *
 * Server-only.
 */

import * as core from "@polaris/core";
import { foundNothing } from "@/lib/agents/session-schedule-input";
import { prisma } from "@polaris/db";
import { readGoal } from "@/lib/polar/goals";
import { finishActive } from "@/lib/polar/finish";
import { notify } from "@/lib/notifications/dispatch";
import { wordsFor } from "@/lib/notifications/notice-words";
import { polarSessionHref, sessionPushTag } from "@/lib/agents/agent-notices";

export const SCHEDULE_EVENT = "agent.schedule";

/** How far back a firing still waits on its turn; older ones are let go. */
const WAITING_DAYS = 7;

/** The task's own screen. */
export const SCHEDULED_HREF = "/polar/scheduled";

/** What a turn's events say about how it ended. Pure. */
export function turnOutcome(
    state: core.AgentSessionState,
    events: readonly { kind: string }[]
): "done" | "failed" | null {
    if (events.some((event) => event.kind === "turn.failed") || state === "failed") return "failed";
    if (events.some((event) => event.kind === "turn.end") || core.isSessionOver(state)) return "done";
    return null;
}

function taskName(schedule: { name: string; prompt: string }): string {
    const name = schedule.name.trim() || schedule.prompt.split(/\r?\n/, 1)[0]?.trim() || "";
    return name.length > 60 ? `${name.slice(0, 59)}...` : name;
}

const SUMMARY_MAX = 600;

/** The agent's newest words in a session, or nothing when they cannot be read. */
async function lastWords(sessionId: string): Promise<string> {
    try {
        const { syncSessionHistorySoon } = await import("@/lib/agents/session-history");
        await syncSessionHistorySoon(sessionId);
        const line = await prisma.agentSessionMessage.findFirst({
            where: { sessionId, role: "agent", kind: "text" },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: { body: true }
        });
        return line?.body.trim() ?? "";
    } catch {
        return "";
    }
}

async function finishesAlone(sessionId: string): Promise<boolean> {
    const row = await prisma.agentSession
        .findUnique({ where: { id: sessionId }, select: { goal: true } })
        .catch(() => null);
    return finishActive(readGoal(row?.goal)?.finish);
}

/** A session's turn ended: finish the firings waiting on it and tell their owners. */
export async function noteScheduledTurnsFinished(
    sessionId: string,
    state: core.AgentSessionState,
    events: readonly { kind: string }[],
    now = new Date()
): Promise<number> {
    const outcome = turnOutcome(state, events);
    if (!outcome) return 0;
    try {
        const waiting = await prisma.agentSessionScheduleRun.findMany({
            where: {
                sessionId,
                finishedAt: null,
                status: { in: ["started", "queued", "delivered"] },
                createdAt: { gte: new Date(now.getTime() - WAITING_DAYS * 86_400_000) }
            },
            orderBy: { createdAt: "asc" },
            take: 5,
            select: {
                id: true,
                createdAt: true,
                schedule: {
                    select: { id: true, name: true, prompt: true, notify: true, createdById: true, archiveEmpty: true }
                }
            }
        });
        let told = 0;
        for (const run of waiting) {
            // Not this firing's turn yet: its prompt has not reached the agent.
            if (!core.isSessionOver(state)) {
                const prompted = await prisma.agentSessionEvent.findFirst({
                    where: { sessionId, kind: "prompt", createdAt: { gte: run.createdAt } },
                    select: { id: true }
                });
                if (!prompted) continue;
            }
            const claimed = await prisma.agentSessionScheduleRun.updateMany({
                where: { id: run.id, finishedAt: null },
                data: { finishedAt: now, outcome }
            });
            if (claimed.count === 0) continue;
            // What the inbox shows of it. A run that found nothing is put away
            // when its task says so, and nobody is told.
            const said = await lastWords(sessionId);
            const empty = run.schedule.archiveEmpty === true && outcome === "done" && foundNothing(said);
            if (said)
                await prisma.agentSessionScheduleRun.updateMany({
                    where: { id: run.id },
                    data: { summary: said.slice(0, SUMMARY_MAX), ...(empty ? { archivedAt: now, seenAt: now } : {}) }
                });
            if (empty || !run.schedule.notify) continue;
            // Work that finishes on its own says how it ended itself.
            if (outcome === "done" && (await finishesAlone(sessionId))) continue;
            const t = await wordsFor(run.schedule.createdById, "polar");
            await notify({
                userId: run.schedule.createdById,
                event: SCHEDULE_EVENT,
                title: t(
                    outcome === "failed" ? "sessionLifecycle.notices.failedTitle" : "sessionLifecycle.notices.doneTitle",
                    { task: taskName(run.schedule) }
                ),
                body: t(outcome === "failed" ? "sessionLifecycle.notices.failedBody" : "sessionLifecycle.notices.doneBody"),
                href: polarSessionHref(sessionId),
                level: outcome === "failed" ? "danger" : "success",
                metadata: { sessionId, scheduleId: run.schedule.id, runId: run.id, outcome },
                push: { tag: sessionPushTag(sessionId) }
            });
            told += 1;
        }
        return told;
    } catch (error) {
        console.error(`[agent-schedule] could not note the turn of ${sessionId}:`, error);
        return 0;
    }
}

/** A firing could not run at all, or was skipped: said at once. */
export async function noticeScheduleProblem(
    task: { id: string; createdById: string; name?: string; prompt: string },
    status: "failed" | "skipped",
    error: string | null
): Promise<void> {
    try {
        const t = await wordsFor(task.createdById, "polar");
        await notify({
            userId: task.createdById,
            event: SCHEDULE_EVENT,
            title: t(
                status === "failed" ? "sessionLifecycle.notices.notRunTitle" : "sessionLifecycle.notices.skippedTitle",
                { task: taskName({ name: task.name ?? "", prompt: task.prompt }) }
            ),
            // The stored reason is in the default language; the task's page
            // shows it beside its firing. The notice says it in theirs.
            body: t(status === "failed" ? "sessionLifecycle.notices.notRunBody" : "sessionLifecycle.notices.skippedBody"),
            href: SCHEDULED_HREF,
            level: status === "failed" ? "danger" : "warning",
            metadata: { scheduleId: task.id, status, ...(error ? { reason: error.slice(0, 300) } : {}) },
            push: { tag: `agent-schedule:${task.id}` }
        });
    } catch (caught) {
        console.error(`[agent-schedule] could not tell about ${task.id}:`, caught);
    }
}
