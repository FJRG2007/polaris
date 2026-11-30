/**
 * Who a person on a screen is to the environment store. Apart from
 * `service.ts`, which the MCP tools and the API load, so that nothing reaching
 * those loads the session machinery with it.
 *
 * Server-only.
 */

import { userHasManage, type SessionUser } from "@/lib/session";
import type { EnvironmentActor } from "./store";

/** A person on a screen. Viewing as somebody else reads and never keeps the
 *  organization's; an administrator always may, as everywhere. */
export async function actorForUser(user: SessionUser): Promise<EnvironmentActor> {
    const manageOrganization = !user.viewingAs && (user.isAdmin || (await userHasManage(user, "agents.environments")));
    return { userId: user.id, manageOrganization };
}
