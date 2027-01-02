/**
 * Telling the person an agent works for: something waits for their approval, a
 * run it started by itself ended, or it stopped itself. Nothing here throws at
 * its caller. Server-only.
 */

import type { AgentRecord, RunRecord } from "./db";
import { notify } from "@/lib/notifications/dispatch";
import { wordsFor } from "@/lib/notifications/notice-words";

export const agentPageHref = (agentId: string) => `/polar?agentPage=${agentId}`;

async function send(
    userId: string,
    agent: Pick<AgentRecord, "id" | "name" | "orgId">,
    event: "agent.approval" | "agent.schedule",
    key: "waiting" | "done" | "failed" | "stopped" | "limited",
    level: "info" | "warning" | "danger",
    detail = ""
): Promise<void> {
    try {
        const t = await wordsFor(userId, "polar");
        await notify({
            userId,
            event,
            title: t(`alwaysOn.notices.${key}Title`, { agent: agent.name }),
            body: t(`alwaysOn.notices.${key}Body`, { detail }),
            href: agentPageHref(agent.id),
            level,
            actionRequired: key === "waiting",
            push: { tag: `polar-agent:${agent.id}:${key}` }
        });
    } catch (error) {
        console.error(`polar: could not tell about the agent ${agent.id}:`, error);
    }
}

export const waiting = (userId: string, agent: AgentRecord, title: string) =>
    send(userId, agent, "agent.approval", "waiting", "warning", title);

export const stopped = (agent: AgentRecord) =>
    send(agent.ownerId, agent, "agent.schedule", "stopped", "danger");

export const limited = (agent: AgentRecord) =>
    send(agent.ownerId, agent, "agent.schedule", "limited", "warning");

export const finished = (agent: AgentRecord, run: RunRecord, ok: boolean) =>
    send(run.userId, agent, "agent.schedule", ok ? "done" : "failed", ok ? "info" : "warning");
