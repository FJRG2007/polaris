/** What an always-on agent has spent, asked by what admits a run and by the run itself. */

import { byHand, limitsOf } from "./shared";
import { alwaysOnDb, type AgentRecord } from "./db";

const DAY = 24 * 60 * 60_000;

/** What the agent's runs cost its owner over the last day. */
export async function spentSince(agent: AgentRecord, now: Date): Promise<number> {
    const spent = await alwaysOnDb().polarAgentRun.aggregate({
        where: {
            agentId: agent.id,
            userId: agent.ownerId,
            createdAt: { gte: new Date(now.getTime() - DAY) }
        },
        _sum: { costUsd: true }
    });
    return spent._sum.costUsd ?? 0;
}

/** The day's limit an agent has reached, and when enough of the day has passed
 *  for it to start by itself again; null while it is under both. */
export async function limitState(
    agent: AgentRecord,
    now: Date
): Promise<{ reason: "runs" | "spend"; resumesAt: Date } | null> {
    const { runsPerDay, spendPerDay } = limitsOf(agent.limits);
    const rows = await alwaysOnDb().polarAgentRun.findMany({
        where: { agentId: agent.id, createdAt: { gte: new Date(now.getTime() - DAY) } },
        orderBy: { createdAt: "asc" },
        take: 1000,
        select: { createdAt: true, costUsd: true, userId: true, trigger: true, status: true }
    });
    const again = (row: { createdAt: Date }) => new Date(row.createdAt.getTime() + DAY);
    const automatic = rows.filter((row) => !byHand(row.trigger) && row.status !== "skipped");
    const runs =
        automatic.length >= runsPerDay ? again(automatic[automatic.length - runsPerDay]!) : null;
    let spent: Date | null = null;
    const own = rows.filter((row) => row.userId === agent.ownerId);
    let left = own.reduce((sum, row) => sum + (row.costUsd ?? 0), 0);
    if (spendPerDay > 0 && left >= spendPerDay) {
        for (const row of own) {
            left -= row.costUsd ?? 0;
            spent = again(row);
            if (left < spendPerDay) break;
        }
    }
    if (spent && (!runs || spent >= runs)) return { reason: "spend", resumesAt: spent };
    return runs ? { reason: "runs", resumesAt: runs } : null;
}
