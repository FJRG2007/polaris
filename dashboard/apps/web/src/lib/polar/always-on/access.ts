/**
 * Who may do what with an agent: its owner everything; somebody it is shared
 * with, directly or through a team or role, the highest level of those grants.
 * Every route and action asks here. Server-only.
 */

import { prisma } from "@polaris/db";
import { companyPolicyFor } from "@/lib/polar/company/load";
import { UNRESTRICTED, allowsAgent, type Policy } from "@/lib/polar/company/rules";
import { z } from "zod";
import { principalsOf } from "@/lib/access/grants";
import { alwaysOnDb, type AgentRecord } from "./db";
import { highestLevel, type AgentAccess, type ShareLevel } from "./shared";

const uuid = z.string().uuid();

/** The `where` of the grants addressed to one person, however they were. */
async function addressedTo(userId: string): Promise<Record<string, unknown>> {
    const principals = await principalsOf(userId);
    return {
        OR: [
            { principalType: "user", principalId: userId },
            { principalType: "team", principalId: { in: [...principals.teamIds] } },
            { principalType: "role", principalId: { in: [...principals.roleIds] } }
        ]
    };
}

/** What the company rules say about one person's agents. */
async function policyOf(userId: string): Promise<Policy> {
    const policy = await companyPolicyFor(userId);
    if (policy === UNRESTRICTED) return policy;
    // Administrators are not held to the company rules (`access.ts`).
    const row = await prisma.user.findUnique({ where: { id: userId }, select: { isAdmin: true } });
    return row?.isAdmin ? UNRESTRICTED : policy;
}

/** The agents shared with a person, by id, each at their highest level: those
 *  shared on the agent itself and those a company rule names for their group,
 *  less what the rules keep from them. */
export async function sharedAgentLevels(userId: string): Promise<Map<string, ShareLevel>> {
    const rows = await alwaysOnDb().polarAgentGrant.findMany({
        where: await addressedTo(userId),
        select: { agentId: true, level: true },
        take: 500
    });
    const held = new Map<string, string[]>();
    for (const row of rows) held.set(row.agentId, [...(held.get(row.agentId) ?? []), row.level]);
    const policy = await policyOf(userId);
    // An agent a rule names is one the group was given.
    for (const agentId of policy.agents ?? []) held.set(agentId, [...(held.get(agentId) ?? []), "chat"]);
    const out = new Map<string, ShareLevel>();
    for (const [agentId, levels] of held) {
        if (!allowsAgent(policy, agentId)) continue;
        const level = highestLevel(levels);
        if (level) out.set(agentId, level);
    }
    return out;
}

export async function accessTo(userId: string, agent: AgentRecord): Promise<AgentAccess | null> {
    if (agent.ownerId === userId) return "owner";
    const policy = await policyOf(userId);
    if (!allowsAgent(policy, agent.id)) return null;
    const rows = await alwaysOnDb().polarAgentGrant.findMany({
        where: { agentId: agent.id, ...(await addressedTo(userId)) },
        select: { level: true },
        take: 50
    });
    const level = highestLevel(rows.map((row) => row.level));
    if (level) return level;
    if (policy.agents?.includes(agent.id)) return "chat";
    // An agent offered to the whole instance can be chatted with by anybody.
    return agent.shared ? "chat" : null;
}

/** The agent and the person's level on it; null alike for a missing one and
 *  one that is not theirs, so an id cannot be probed. */
export async function agentForUser(
    userId: string,
    agentId: string
): Promise<{ agent: AgentRecord; access: AgentAccess } | null> {
    if (!uuid.safeParse(agentId).success) return null;
    const agent = await alwaysOnDb().polarAgent.findUnique({ where: { id: agentId } });
    if (!agent) return null;
    const access = await accessTo(userId, agent);
    return access ? { agent, access } : null;
}
