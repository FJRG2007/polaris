/**
 * Which saved machine a session starts from, if any. Small on purpose: the
 * start path reads it, and `saved.ts` reaches back into the start path.
 */

import { machineDb } from "./db";
import { prisma } from "@polaris/db";
import { AsyncLocalStorage } from "node:async_hooks";

const starting = new AsyncLocalStorage<string>();

/** Run a start whose new session is built from this saved machine. */
export function startingFrom<T>(savedId: string, work: () => T): T {
    return starting.run(savedId, work);
}

export const startingFromId = (): string | null => starting.getStore() ?? null;

/** Whether this person may start a session on that saved machine. */
export async function ownsSavedMachine(userId: string, id: string): Promise<boolean> {
    const found = await machineDb().agentSavedMachine.findFirst({
        where: { id, ownerId: userId, copy: false, state: "ready" },
        select: { id: true }
    });
    return found !== null;
}

export async function noteStartedFrom(sessionId: string, savedId: string): Promise<void> {
    await machineDb().agentMachine.upsert({
        where: { sessionId },
        create: { sessionId, startedFromId: savedId },
        update: { startedFromId: savedId }
    });
}

/**
 * The saved machine this session is built from and the server holding it, or
 * null for the standard one: none chosen, deleted since, or not its starter's.
 */
export async function savedImageFor(
    sessionId: string
): Promise<{ image: string; hostId: string | null } | null> {
    const table = machineDb().agentMachine;
    if (!table) return null;
    const machine = await table.findUnique({ where: { sessionId } });
    if (!machine?.startedFromId) return null;
    const [session, saved] = await Promise.all([
        prisma.agentSession.findUnique({ where: { id: sessionId }, select: { startedById: true } }),
        machineDb().agentSavedMachine.findUnique({ where: { id: machine.startedFromId } })
    ]);
    if (!saved || saved.state !== "ready" || saved.ownerId !== session?.startedById) return null;
    return { image: saved.image, hostId: saved.hostId };
}
