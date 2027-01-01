/**
 * Delete an archived session's conversation and files for good. The row itself
 * stays, emptied and out of every list: spend limits and usage are counted from
 * it, and deleting it would hand back money already spent.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { discardSessionArtifacts } from "./session-artifacts";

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
    const row = await prisma.agentSession.findFirst({ where: mine, select: { workState: true } });
    if (!row || row.workState === "kept") return false;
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
            data: { title: "", tags: [], contentDeletedAt: new Date() },
            select: { id: true }
        })
    ]);
    return true;
}
