/**
 * Who an automation acts as, and who may touch one.
 *
 * An automation runs as whoever last published it, re-checked on every run: a
 * banned, disabled or deleted author, one who lost `automations.use`, or one who
 * no longer administers the organization the automation belongs to, stops it.
 * Nothing it does is more than that account could do by hand.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { isUuid } from "@/lib/uuid";
import type { RunActor } from "./types";
import { sessionCan, type SessionUser } from "@/lib/session";
import { orgCan, resolveOrgAccess } from "@/lib/orgs/org-service";
import { mayUseOne } from "./access";

/** A shelf: an organization's, or one account's. */
export interface Shelf {
    readonly orgId: string | null;
    readonly userId: string | null;
}

/** What org permission makes someone the author of an organization's automations. */
export const ORG_EDIT_PERMISSION = "spaces.manage";

/**
 * What a scoped account may open: one automation of its own personal shelf that
 * it holds a grant on. A shelf with no automation id (the list, a new one, a
 * folder) is not one of those.
 */
async function lentOne(actor: RunActor, shelf: Shelf): Promise<boolean> {
    const id = (shelf as { id?: string }).id;
    if (!id || shelf.orgId || shelf.userId !== actor.id) return false;
    return mayUseOne(actor, id);
}

export async function mayReadShelf(actor: RunActor, shelf: Shelf): Promise<boolean> {
    if (actor.scoped) return lentOne(actor, shelf);
    if (shelf.orgId) return orgCan(await resolveOrgAccess(actor, shelf.orgId), "org.read");
    return shelf.userId === actor.id;
}

/** What somebody may do with a shelf's automations beyond seeing them; each includes the ones before. */
export type ShelfAction = "run" | "edit" | "manage";

const ORG_GRANTS: Readonly<Record<ShelfAction, readonly core.OrgPermission[]>> = {
    run: [ORG_EDIT_PERMISSION, "automations.run", "automations.edit", "automations.manage"],
    edit: [ORG_EDIT_PERMISSION, "automations.edit", "automations.manage"],
    manage: [ORG_EDIT_PERMISSION, "automations.manage"]
};

/**
 * Run by hand, edit and publish (the default), or delete and share. The same
 * check the screens use to hide what it refuses. A personal shelf is its
 * owner's for all three.
 */
export async function mayEditShelf(
    actor: RunActor,
    shelf: Shelf,
    action: ShelfAction = "edit"
): Promise<boolean> {
    if (actor.scoped) return lentOne(actor, shelf);
    if (!shelf.orgId) return shelf.userId === actor.id;
    const held = await resolveOrgAccess(actor, shelf.orgId);
    return ORG_GRANTS[action].some((permission) => orgCan(held, permission));
}

/**
 * Whether this actor may let an automation reach the local network: an
 * administrator of the organization (its owner or a role holding every
 * permission, not merely one that edits its work) for an org automation, an
 * instance administrator for their own personal one. Checked again on every
 * run against whoever published it, so an editor who is not one cannot point
 * an allowed automation somewhere new and publish it onto the network.
 */
export async function mayAllowLocalNetwork(actor: RunActor, shelf: Shelf): Promise<boolean> {
    if (shelf.orgId)
        return (
            (await resolveOrgAccess(actor, shelf.orgId))?.permissions.includes(
                core.ALL_ORG_PERMISSIONS
            ) ?? false
        );
    return shelf.userId === actor.id && actor.isAdmin;
}

/** The account a run acts as, when it still may; null stops the run. */
export async function automationRunner(automation: {
    id?: string;
    runAsId: string | null;
    orgId: string | null;
    userId: string | null;
}): Promise<RunActor | null> {
    const userId = automation.runAsId;
    if (!userId || !isUuid(userId)) return null;
    const found = await prisma.user.findFirst({
        where: { id: userId, bannedAt: null, disabledAt: null },
        select: { id: true, email: true, name: true, isAdmin: true }
    });
    if (!found) return null;
    const user: SessionUser = { ...found, sessionId: "" };
    const actor = { id: found.id, isAdmin: found.isAdmin };
    // Everything, or - for an account an app's automation was lent to - this one.
    if (!(await sessionCan(user, "automations.use"))) {
        const personal = !automation.orgId && automation.userId === found.id;
        return automation.id && personal && (await mayUseOne(actor, automation.id)) ? actor : null;
    }
    if (!(await mayEditShelf(actor, automation))) return null;
    return actor;
}
