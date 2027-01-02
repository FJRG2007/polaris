/**
 * Compact the long conversations of idle sessions whose owner asked for it.
 * Server-only.
 */

import { prisma } from "@polaris/db";
import * as rule from "./idle-compact-rule";
import { pausedSessionIds } from "./machine/db";
import { promptSession } from "./session-runtime";
import { addSessionMessage } from "./session-service";

const SWEEP_MOST = 50;

export async function sweepIdleCompaction(now = new Date()): Promise<number> {
    const rows = await prisma.agentSession.findMany({
        where: {
            autoCompact: true,
            state: "idle",
            contextTokens: { gte: rule.COMPACT_FROM_TOKENS },
            lastEventAt: {
                gte: new Date(now.getTime() - rule.COMPACT_IDLE_TO_MS),
                lte: new Date(now.getTime() - rule.COMPACT_IDLE_FROM_MS)
            }
        },
        select: {
            id: true,
            cli: true,
            state: true,
            contextTokens: true,
            lastEventAt: true,
            autoCompactedAt: true
        },
        orderBy: { lastEventAt: "asc" },
        take: SWEEP_MOST
    });
    if (rows.length === 0) return 0;
    // A sleeping machine is left asleep.
    const asleep = await pausedSessionIds(rows.map((row) => row.id));
    let compacted = 0;
    for (const row of rows) {
        if (asleep.has(row.id)) continue;
        const said = await prisma.agentSessionMessage.findFirst({
            // A command typed to the tool is not a message of the person's: counting
            // the "/compact" itself would send it again on every quiet spell.
            where: { sessionId: row.id, role: "user", NOT: { body: { startsWith: "/" } } },
            orderBy: { createdAt: "desc" },
            select: { createdAt: true }
        });
        const due = rule.dueForCompaction({
            ...row,
            lastUserAt: said?.createdAt ?? null,
            compactedAt: row.autoCompactedAt,
            now
        });
        if (!due) continue;
        // Claimed first, so two passes never both send it.
        const claimed = await prisma.agentSession.updateMany({
            where: {
                id: row.id,
                state: "idle",
                autoCompact: true,
                autoCompactedAt: row.autoCompactedAt
            },
            data: { autoCompactedAt: now }
        });
        if (claimed.count === 0) continue;
        try {
            await promptSession(row.id, rule.COMPACT_COMMANDS[row.cli]!);
            await addSessionMessage(
                row.id,
                "system",
                "The conversation was compacted while the session sat idle."
            );
            compacted += 1;
        } catch (error) {
            console.error(`[agent-session] ${row.id}: idle compaction failed:`, error);
        }
    }
    return compacted;
}
