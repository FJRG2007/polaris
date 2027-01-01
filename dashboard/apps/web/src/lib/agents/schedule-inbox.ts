/**
 * The inbox of scheduled runs: what each of a person's runs found, which they
 * have not read, and what was put away. Every read and write is bounded to the
 * tasks they made.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import * as inputs from "@/lib/agents/session-schedule-input";

const PAGE = 30;

export async function scheduleInbox(
    userId: string,
    query: inputs.InboxQuery
): Promise<{ items: inputs.ScheduleInboxItem[]; next: string | null; unread: number }> {
    // A run is news once it ended, or could not run at all.
    const ended = { OR: [{ finishedAt: { not: null } }, { status: { in: ["failed", "skipped"] } }] };
    const [rows, unread] = await Promise.all([
        prisma.agentSessionScheduleRun.findMany({
            where: {
                schedule: {
                    createdById: userId,
                    ...(query.repoId
                        ? { OR: [{ repoId: query.repoId }, { extraRepoIds: { has: query.repoId } }] }
                        : {})
                },
                ...(query.taskId ? { scheduleId: query.taskId } : {}),
                ...(query.unread ? { seenAt: null } : {}),
                archivedAt: query.archived ? { not: null } : null,
                ...ended
            },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: PAGE + 1,
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            select: {
                id: true,
                status: true,
                outcome: true,
                summary: true,
                error: true,
                sessionId: true,
                createdAt: true,
                seenAt: true,
                archivedAt: true,
                schedule: {
                    select: { id: true, name: true, prompt: true, repo: { select: { repoFullName: true } } }
                }
            }
        }),
        prisma.agentSessionScheduleRun.count({
            where: { schedule: { createdById: userId }, seenAt: null, archivedAt: null, ...ended }
        })
    ]);
    const page = rows.slice(0, PAGE);
    // With several repositories, each run is in the one its session worked in.
    const sessions = await prisma.agentSession.findMany({
        where: { id: { in: page.flatMap((row) => row.sessionId ?? []) }, startedById: userId },
        select: { id: true, repo: { select: { repoFullName: true } } }
    });
    const repoOf = new Map(sessions.map((session) => [session.id, session.repo?.repoFullName ?? ""]));
    return {
        items: page.map((row) => ({
            id: row.id,
            taskId: row.schedule.id,
            taskName: row.schedule.name || row.schedule.prompt.slice(0, 60),
            repoFullName: (row.sessionId && repoOf.get(row.sessionId)) || row.schedule.repo?.repoFullName || "",
            status: (inputs.PERSONAL_RUN_STATUSES as readonly string[]).includes(row.status)
                ? (row.status as inputs.PersonalRunStatus)
                : "failed",
            outcome: row.outcome === "done" || row.outcome === "failed" ? row.outcome : null,
            summary: row.summary || row.error || "",
            sessionId: row.sessionId,
            at: row.createdAt.toISOString(),
            unread: row.seenAt === null,
            archived: row.archivedAt !== null
        })),
        next: rows.length > PAGE ? (page.at(-1)?.id ?? null) : null,
        unread
    };
}

export async function changeInbox(
    userId: string,
    action: "read" | "unread" | "archive" | "restore",
    ids: readonly string[],
    now = new Date()
): Promise<number> {
    const data =
        action === "read"
            ? { seenAt: now }
            : action === "unread"
              ? { seenAt: null }
              : action === "archive"
                ? { archivedAt: now, seenAt: now }
                : { archivedAt: null };
    const { count } = await prisma.agentSessionScheduleRun.updateMany({
        where: { id: { in: [...ids] }, schedule: { createdById: userId } },
        data
    });
    return count;
}
