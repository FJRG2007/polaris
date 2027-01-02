/**
 * What becomes of a session whose computer no longer runs it: the app was
 * closed or updated, the computer restarted, or the agent quit by itself.
 *
 * Work left to finish on its own is recorded as failed, which is what its sweep
 * starts again (`sweepStalled`); nobody asked it to stop. Everything else ends,
 * and says why.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { readGoal } from "@/lib/polar/goals";
import { finishSession } from "@/lib/agents/session-service";

/** Translated on screen by `knownAgentText`. */
export const COMPUTER_CLOSED =
    "Polaris was closed on the computer running this session. Send a message to carry on.";

/** A start still on its way to the computer is not one it lost. */
const SETTLED_MS = 2 * 60_000;

/** End a session that was left to finish on its own, so it is started again.
 *  True when it was one. Work already done and not yet handed in is left alone:
 *  its sweep hands it in first, and the next heartbeat ends it. */
export async function endUnattended(sessionId: string): Promise<boolean> {
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { goal: true }
    });
    const goal = readGoal(row?.goal);
    if (goal?.finish?.status !== "working") return false;
    if (goal.status === "active") await finishSession(sessionId, "failed", COMPUTER_CLOSED);
    return true;
}

/** End what this computer was running and its heartbeat no longer lists. */
export async function endLostSessions(
    runnerId: string,
    held: readonly string[],
    now = Date.now()
): Promise<void> {
    // A full list may leave some out.
    if (held.length >= core.RUNNER_LIMITS.sessions) return;
    const lost = await prisma.agentSession.findMany({
        where: {
            runnerId,
            place: "computer",
            state: { notIn: ["queued", "stopped", "failed"] },
            startedAt: { lt: new Date(now - SETTLED_MS) },
            id: { notIn: [...held] }
        },
        select: { id: true },
        take: core.RUNNER_LIMITS.sessions
    });
    for (const { id } of lost)
        if (!(await endUnattended(id))) await finishSession(id, "failed", COMPUTER_CLOSED);
}
