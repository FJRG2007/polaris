/**
 * Who a person on a screen is to the environment store. Apart from
 * `service.ts`, which the MCP tools and the API load, so that nothing reaching
 * those loads the session machinery with it.
 *
 * Server-only.
 */

import * as agentShelf from "@/lib/agents/shelf";
import { userHasManage, type SessionUser } from "@/lib/session";
import type { EnvironmentActor } from "./store";

/** A person on a screen, on the workspace they have open. Viewing as somebody
 *  else reads and never keeps the organization's; an administrator always may,
 *  as everywhere. On an organization's shelf, its role decides; on one they no
 *  longer belong to, its shared environments are not theirs to see. */
export async function actorForUser(user: SessionUser): Promise<EnvironmentActor | null> {
    const shelf = await agentShelf.openAgentShelf(user);
    if (!shelf.member) return null;
    const keeps = shelf.orgId
        ? shelf.canManage
        : user.isAdmin || (await userHasManage(user, "agents.environments"));
    return { userId: user.id, manageOrganization: !user.viewingAs && keeps, orgId: shelf.orgId };
}
