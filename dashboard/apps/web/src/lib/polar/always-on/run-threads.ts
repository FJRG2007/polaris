/**
 * The chats an agent's automatic runs opened for themselves. They are archived
 * from the start, so nobody meets them in the chat list and nothing else would
 * ever delete them: they go with their run. Server-only.
 */

import { prisma } from "@polaris/db";
import { byHand } from "./shared";
import { alwaysOnDb, type RunRecord } from "./db";

type Run = Pick<RunRecord, "id" | "userId" | "trigger" | "threadId">;

/** Delete the chats of `runs`, all about to be deleted themselves. One the
 *  person took out of the archive or wrote in, or that a run kept still uses,
 *  stays. */
export async function dropRunThreads(runs: readonly Run[]): Promise<void> {
    const byPerson = new Map<string, string[]>();
    for (const run of runs) {
        if (!run.threadId || byHand(run.trigger)) continue;
        byPerson.set(run.userId, [...(byPerson.get(run.userId) ?? []), run.threadId]);
    }
    if (byPerson.size === 0) return;
    const { deletePolarThreads } = await import("@/lib/polar/threads");
    for (const [userId, threadIds] of byPerson) {
        const [archived, written, kept] = await Promise.all([
            prisma.polarThread.findMany({
                where: { userId, id: { in: threadIds }, archivedAt: { not: null } },
                select: { id: true }
            }),
            prisma.polarMessage.findMany({
                where: {
                    threadId: { in: threadIds },
                    role: "user",
                    NOT: { id: { startsWith: "run-" } }
                },
                select: { threadId: true },
                distinct: ["threadId"]
            }),
            alwaysOnDb().polarAgentRun.findMany({
                where: { threadId: { in: threadIds }, id: { notIn: runs.map((run) => run.id) } },
                select: { threadId: true }
            })
        ]);
        const stays = new Set([...written, ...kept].map((row) => row.threadId));
        await deletePolarThreads(
            userId,
            archived.map((row) => row.id).filter((id) => !stays.has(id))
        );
    }
}
