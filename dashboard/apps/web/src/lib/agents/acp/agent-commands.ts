/**
 * The "/" commands an agent says it runs (ACP `available_commands_update`,
 * https://agentclientprotocol.com/protocol/slash-commands), read as untrusted
 * input and bounded before they are kept on the session.
 */

import { z } from "zod";

export const MAX_AGENT_COMMANDS = 200;
const MAX_DESCRIPTION = 300;

export interface AgentCommand {
    readonly name: string;
    readonly description: string;
}

const command = z.object({
    name: z
        .string()
        .trim()
        .transform((name) => name.replace(/^\//, ""))
        .pipe(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_:.-]{0,63}$/)),
    description: z
        .string()
        .catch("")
        .transform((text) => text.replace(/\s+/g, " ").trim().slice(0, MAX_DESCRIPTION))
});

/** The commands in a reported or stored list; an entry that does not read is
 *  left out, and a name appears once. */
export function agentCommandList(value: unknown): AgentCommand[] {
    if (!Array.isArray(value)) return [];
    const found = new Map<string, AgentCommand>();
    for (const entry of value.slice(0, MAX_AGENT_COMMANDS)) {
        const parsed = command.safeParse(entry);
        if (parsed.success && !found.has(parsed.data.name)) found.set(parsed.data.name, parsed.data);
    }
    return [...found.values()];
}
