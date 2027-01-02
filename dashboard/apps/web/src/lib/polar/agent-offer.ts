/**
 * The tool Polar offers a new agent with: it draws a card and creates nothing.
 * The person opens it, reads and changes what was proposed, and creates it
 * themselves. Client-safe.
 */

import { z } from "zod";
import { AGENT_DESCRIPTION_MAX, AGENT_INSTRUCTIONS_MAX, AGENT_NAME_MAX } from "@/lib/polar/agents/shared";

export const POLAR_OFFER_AGENT_TOOL = "polar_offer_agent";

export const agentOfferSchema = z.object({
    name: z.string().trim().min(1).max(AGENT_NAME_MAX),
    description: z.string().trim().max(AGENT_DESCRIPTION_MAX).default(""),
    instructions: z.string().trim().min(1).max(AGENT_INSTRUCTIONS_MAX)
});

export type AgentOffer = z.infer<typeof agentOfferSchema>;

export function agentOfferOf(input: unknown): AgentOffer | null {
    const read = agentOfferSchema.safeParse(input);
    return read.success ? read.data : null;
}
