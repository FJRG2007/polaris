/**
 * Which of a person's Polar projects, agents, skills and code-review repos the
 * open workspace shows. The shelf is the agents' one (`lib/agents/shelf.ts`):
 * rows with no organization are the personal shelf, which is everything made
 * before Polar could belong to an organization, and an organization's shelf
 * holds what was made while it was open.
 *
 * The stores take the result as an optional last argument: left out, a call
 * reads every row of the owner as before (webhooks, automations and chat turns
 * have no open workspace); null, the open organization is one the person left
 * and nothing is listed or changed.
 *
 * Server-only.
 */

import * as agentShelf from "@/lib/agents/shelf";

/** The `orgId` filter of the open shelf, or null when it lists nothing. */
export type PolarOrg = { orgId: string | null } | null;

export async function polarShelfOrg(user: { id: string; isAdmin: boolean }): Promise<PolarOrg> {
    return agentShelf.agentShelfOrg(await agentShelf.openAgentShelf(user));
}

/**
 * The where fragment for a store call: empty when unscoped, the shelf's filter,
 * or null when the call must find nothing.
 */
export function polarScope(org: PolarOrg | undefined): { orgId?: string | null } | null {
    return org === undefined ? {} : org;
}
