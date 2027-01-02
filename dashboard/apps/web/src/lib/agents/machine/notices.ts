/**
 * What happened to a session's machine, raised as an event: off on the bell
 * unless the person turns it on, and posted, signed, to each of their webhooks
 * that chose it. A failure is `agent.ended`, raised where sessions end.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { notify } from "@/lib/notifications/dispatch";
import { wordsFor } from "@/lib/notifications/notice-words";
import { polarSessionHref, sessionPushTag } from "../agent-notices";

export type MachineNotice = "ready" | "paused" | "stopped";

/** Never throws: a notice must not undo what it reports. */
export async function noticeMachine(sessionId: string, kind: MachineNotice): Promise<void> {
    try {
        const row = await prisma.agentSession.findUnique({
            where: { id: sessionId },
            select: { title: true, place: true, startedById: true }
        });
        // Only a machine Polaris runs; a computer or a server is nobody's to report.
        if (!row?.startedById || row.place !== "local") return;
        const t = await wordsFor(row.startedById, "notices");
        await notify({
            userId: row.startedById,
            event: `agent.machine.${kind}`,
            title: t(`agents.machine.${kind}Title`, { session: row.title }),
            body: t(`agents.machine.${kind}Body`),
            href: polarSessionHref(sessionId),
            level: "info",
            metadata: { sessionId },
            push: { tag: sessionPushTag(sessionId) }
        });
    } catch (error) {
        console.error(`polaris: could not raise the machine notice of ${sessionId}:`, error);
    }
}
