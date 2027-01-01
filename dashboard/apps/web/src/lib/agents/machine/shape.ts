/**
 * The size a session's machine is started with and resized to, read from the
 * session's own choice, its environment's and the administrator's ceiling.
 */

import { machineDb } from "./db";
import { prisma } from "@polaris/db";
import { resolveShape, type Shape } from "./size";
import { sessionLimits } from "../session-capacity";

export async function sessionShape(sessionId: string): Promise<Shape> {
    const ceiling = await sessionLimits();
    const db = machineDb();
    if (!db.agentMachine) return ceiling;
    const [own, session] = await Promise.all([
        db.agentMachine.findUnique({ where: { sessionId } }),
        prisma.agentSession.findUnique({ where: { id: sessionId }, select: { environmentId: true } })
    ]);
    const environment = session?.environmentId
        ? await db.agentEnvironmentMachine.findUnique({ where: { environmentId: session.environmentId } })
        : null;
    return resolveShape(own, environment, ceiling);
}
