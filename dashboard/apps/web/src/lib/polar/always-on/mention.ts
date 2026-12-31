/**
 * Naming an always-on agent in a team chat, where `@polar` works: the answer is
 * the asker's, with the asker's access, and the agent's instructions on top.
 * Only an agent the asker may use answers. Server-only.
 */

import { alwaysOnDb } from "./db";
import { notesPrompt } from "./memory";
import { sharedAgentLevels } from "./access";
import { rulesOf } from "@/lib/polar/agents/permissions";
import { withAgentRules } from "@/lib/polar/agents/chat-permissions";
import type { MentionToolkit } from "@/lib/chat/polar-calls";

export interface NamedAgent {
    id: string;
    name: string;
    /** Added to the system prompt. */
    brief: string;
    /** The toolkit without what the agent's rules deny whole. */
    narrow: (kit: MentionToolkit | null) => MentionToolkit | null;
}

/** Whether `body` names `name` with an @, as a whole word. Pure. */
export function mentionsName(body: string, name: string): boolean {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    return new RegExp(`(^|[^\\w@])@${escaped}(?![\\w-])`, "iu").test(body);
}

export async function mentionedAgent(userId: string, body: string): Promise<NamedAgent | null> {
    if (!body.includes("@")) return null;
    const granted = await sharedAgentLevels(userId);
    const agents = await alwaysOnDb().polarAgent.findMany({
        where: { OR: [{ ownerId: userId, alwaysOn: true }, { id: { in: [...granted.keys()] } }] },
        take: 100
    });
    // The longest name first, so "Sales EU" is not taken for "Sales".
    const agent = agents
        .sort((a, b) => b.name.length - a.name.length)
        .find((each) => mentionsName(body, each.name));
    if (!agent) return null;
    const rules = rulesOf(agent.permission);
    const brief = [
        `The person asked for their agent "${agent.name}". Answer as that agent.`,
        `Its instructions:\n${agent.instructions}`,
        await notesPrompt(agent.id, userId)
    ].join("\n\n");
    return {
        id: agent.id,
        name: agent.name,
        brief,
        narrow: (kit) => {
            if (!kit) return null;
            const tools = withAgentRules(kit.tools, rules);
            const allowed = (name: string) => name in tools;
            return {
                ...kit,
                tools,
                first: kit.first.filter(allowed),
                activeFor: (found) => kit.activeFor(found).filter(allowed)
            };
        }
    };
}
