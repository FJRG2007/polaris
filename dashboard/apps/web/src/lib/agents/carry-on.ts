/**
 * A turn the server's restart cut off carries on by itself, when the session's
 * switch is on or it was left to finish on its own. Apart from the sweep that calls it so it can be tested.
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { readGoal } from "@/lib/polar/goals";
import { finishActive } from "@/lib/polar/finish";
import { addSessionMessage } from "@/lib/agents/session-service";

/** What a turn the server's restart cut off is asked once the session is back. */
export const CARRY_ON_AFTER_RESTART =
    "The server restarted while you were working. Carry on where you left off.";

/**
 * A turn was running when the machine went away, and the session carries on by
 * itself (`autoResume`): ask for the rest once the agent is up. Claimed on the
 * row as it was read, so two sweeps never ask twice; the wait for the agent is
 * not held up by the sweep.
 */
export async function carryOnAfterReopen(
    session: {
        id: string;
        state: string;
        autoResume: boolean;
        goal?: unknown;
        lastProbedAt: Date | null;
    },
    send: (sessionId: string, text: string) => Promise<unknown>
): Promise<void> {
    const alone = finishActive(readGoal(session.goal)?.finish);
    if (session.state !== "working" || !(session.autoResume || alone)) return;
    const claimed = await prisma.agentSession.updateMany({
        where: { id: session.id, lastProbedAt: session.lastProbedAt },
        data: { lastProbedAt: new Date() }
    });
    if (claimed.count === 0) return;
    void send(session.id, CARRY_ON_AFTER_RESTART)
        .then(async (sent) => {
            if (!sent)
                await addSessionMessage(session.id, "system", "Send your last message again to carry on.");
        })
        .catch((error: unknown) =>
            console.error(`[agent-session] ${session.id}: did not carry on after the restart:`, error)
        );
}
