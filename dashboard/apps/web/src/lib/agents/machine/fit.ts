/**
 * What a machine that has just come up needs: nothing is paused on it, and one
 * that was started before its size was chosen takes it now.
 */

import { machineDb } from "./db";
import { sessionShape } from "./shape";
import { resizeEngine } from "./engine";
import { sessionLimits } from "../session-capacity";
import { sessionContainerName } from "../session-commands";

export async function machineStarted(sessionId: string): Promise<void> {
    await machineDb().agentMachine?.updateMany({
        where: { sessionId },
        data: { pausedAt: null, pausedBy: null, removedAt: null }
    });
}

/** Give a machine started at the default size the one its session asks for.
 *  Best effort: it runs either way, and the panel can resize it again. */
export async function fitMachine(sessionId: string, hostId: string | null): Promise<void> {
    await machineStarted(sessionId);
    const [shape, ceiling] = await Promise.all([sessionShape(sessionId), sessionLimits()]);
    if (shape.cpus === ceiling.cpus && shape.memoryMb === ceiling.memoryMb) return;
    await resizeEngine(hostId, sessionContainerName(sessionId), shape).catch((error) =>
        console.error(`[agent-machine] ${sessionId}: started without its size:`, error)
    );
}
