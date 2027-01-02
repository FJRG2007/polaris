/**
 * How many lines a session's checkout adds and removes, counted when a turn
 * ends and kept on the session, so a list of many sessions asks no machine.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { touchSession } from "./session-live";
import { runInSession } from "./session-runtime";
import { parseTotals, totalsScript } from "./session-changes";

export async function measureSessionLines(sessionId: string): Promise<void> {
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { workdir: true, baseRef: true, repoId: true, state: true }
    });
    if (!row?.repoId || !row.workdir) return;
    if (core.isSessionOver(row.state as core.AgentSessionState)) return;
    const result = await runInSession(
        sessionId,
        totalsScript({ workdir: row.workdir, baseRef: row.baseRef })
    );
    const totals = parseTotals(result.output);
    if (!totals) return;
    await prisma.agentSession.updateMany({
        where: { id: sessionId },
        data: { linesAdded: totals.added, linesRemoved: totals.removed }
    });
    touchSession(sessionId);
}
