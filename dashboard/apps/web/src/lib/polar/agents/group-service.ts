/**
 * The agents of one group chat. Each is read as the person asking, so a chat
 * never reaches an agent they may not use, and what an answer may do stays
 * theirs. Server-only.
 */

import { prisma } from "@polaris/db";
import { agentFor, listAgents } from "./store";
import type { PolarOrg } from "@/lib/polar/shelf";
import { GROUP_MEMBERS_MAX, groupBrief, pickSpeaker, type GroupAgent } from "./group";
import type { AgentView } from "./shared";

async function threadOf(userId: string, threadId: string) {
    return prisma.polarThread.findFirst({
        where: { id: threadId, userId },
        select: { agentId: true, memberAgentIds: true }
    });
}

async function membersOf(userId: string, ids: readonly string[]): Promise<AgentView[]> {
    const found = await Promise.all(ids.slice(0, GROUP_MEMBERS_MAX).map((id) => agentFor(userId, id)));
    return found.filter((agent): agent is AgentView => agent !== null);
}

/** Who answers this message, and the brief a group adds; the lead alone is
 *  returned as it came. `pending` are the agents picked before the chat was
 *  stored, read only while there is no chat to hold them. */
export async function groupTurn(
    userId: string,
    threadId: string,
    lead: AgentView,
    text: string,
    pending: readonly string[] = []
): Promise<{ agent: AgentView; brief: string; speaker: string | null }> {
    const thread = await threadOf(userId, threadId);
    const asked = thread ? thread.memberAgentIds : pending.filter((id) => id !== lead.id);
    const members = await membersOf(userId, [...new Set(asked)]);
    if (members.length === 0) return { agent: lead, brief: "", speaker: null };
    const agent = pickSpeaker(lead, members, text);
    const others = [lead, ...members].filter((each) => each.id !== agent.id);
    return { agent, brief: groupBrief(agent, others), speaker: agent.name };
}

export interface GroupView {
    members: GroupAgent[];
    /** The agents that could join. */
    choices: GroupAgent[];
}

const brief = ({ id, name }: GroupAgent) => ({ id, name });

export async function readGroup(
    userId: string,
    threadId: string,
    org?: PolarOrg,
    /** The agent a chat not stored yet was started with. */
    startedWith?: string
): Promise<GroupView | null> {
    const thread = await threadOf(userId, threadId);
    const leadId = thread ? thread.agentId : startedWith;
    if (!leadId) return null;
    const [members, all] = await Promise.all([
        membersOf(userId, thread?.memberAgentIds ?? []),
        listAgents(userId, org)
    ]);
    return {
        members: members.map(brief),
        choices: all.filter((agent) => agent.id !== leadId).map(brief)
    };
}

export async function setGroup(
    userId: string,
    threadId: string,
    ids: readonly string[]
): Promise<boolean> {
    const thread = await threadOf(userId, threadId);
    if (!thread?.agentId) return false;
    const wanted = [...new Set(ids)].filter((id) => id !== thread.agentId);
    const members = await membersOf(userId, wanted);
    if (members.length !== wanted.length) return false;
    await prisma.polarThread.updateMany({
        where: { id: threadId, userId },
        data: { memberAgentIds: members.map((agent) => agent.id) }
    });
    return true;
}
