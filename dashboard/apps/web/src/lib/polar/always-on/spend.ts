/** What an always-on agent has spent, asked by what admits a run and by the run itself. */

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
