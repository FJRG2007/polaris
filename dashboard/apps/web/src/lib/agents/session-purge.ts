/**
 * Delete an archived session's conversation and files for good. The row itself
 * stays, emptied and out of every list: spend limits and usage are counted from
 * it, and deleting it would hand back money already spent.
 *
 * Server-only.
 */

import { Prisma, prisma } from "@polaris/db";
import { discardSessionArtifacts } from "./session-artifacts";

/** A conversation file where a coding tool keeps them; the path came from the
 *  session's machine, so nothing a shell would read is let through. */
const TRANSCRIPT =
    /^(?:~|(?:\/[A-Za-z0-9._-]+)+)\/\.(?:claude|codex)[A-Za-z0-9_-]*\/(?:projects|sessions)\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.jsonl$/;

/** The command that removes it and, beside it, its subagents' folder. Pure. */
export function transcriptRemoval(path: string | null): string | null {
    if (!path || path.length > 1024 || !TRANSCRIPT.test(path)) return null;
    if (path.split("/").some((part) => part === ".." || part === ".")) return null;
    const folder = /\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.jsonl$/i.test(path)
        ? ` && rm -rf -- ${path.slice(0, -".jsonl".length)}`
        : "";
    return `rm -f -- ${path}${folder}`;
}

/**
 * False when nothing was deleted: not the person's, not archived, still
 * running, or holding work that was never pushed.
 */
export async function purgeSession(userId: string, sessionId: string): Promise<boolean> {
    const mine = {
        id: sessionId,
        startedById: userId,
        polarHiddenAt: { not: null },
        contentDeletedAt: null,
        state: { in: ["stopped", "failed"] }
    };
    const row = await prisma.agentSession.findFirst({
        where: mine,
        select: { workState: true, transcriptPath: true }
    });
    if (!row || row.workState === "kept") return false;
    // The tool's own copy, where its machine is still there to be asked.
    const removal = transcriptRemoval(row.transcriptPath);
    if (removal)
        await import("./session-runtime")
            .then(({ runInSession }) => runInSession(sessionId, removal, { evenIfFinished: true }))
            .catch(() => undefined);
    // The bytes first: their rows are how they are found again.
    await discardSessionArtifacts([sessionId]);
    const where = { sessionId };
    await prisma.$transaction([
        prisma.agentSessionArtifact.deleteMany({ where }),
        prisma.agentSessionMessage.deleteMany({ where }),
        prisma.agentSessionEvent.deleteMany({ where }),
        prisma.agentQueuedPrompt.deleteMany({ where }),
        prisma.agentPermissionRequest.deleteMany({ where }),
        prisma.agentSessionWebhook.deleteMany({ where }),
        prisma.agentSession.update({
            where: { id: sessionId },
            data: {
                title: "",
                tags: [],
                // Words out of the conversation, kept on the row itself.
                todos: Prisma.DbNull,
                goal: Prisma.DbNull,
                contentDeletedAt: new Date()
            },
            select: { id: true }
        })
    ]);
    return true;
}
