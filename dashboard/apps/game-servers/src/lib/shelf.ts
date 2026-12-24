/**
 * Which game servers the open workspace shows, and whether a new one may be put
 * on it.
 *
 * A server belongs to its owner's personal shelf (`orgId` null, which is every
 * server made before servers could belong to an organization) or to one
 * organization. The list follows the workspace the person has open, the same
 * way Deploy and Tasks do.
 */

import { host } from "@polaris/app-host";
import { hasOrgPermission } from "@polaris/core";
import type { Prisma } from "@polaris/db";

export interface GameShelf {
    /** The organization whose servers are listed, or null for the personal shelf. */
    readonly orgId: string | null;
    /** Whether a server created now may be put on this shelf. */
    readonly canCreate: boolean;
}

/** The permission an organization role needs to add or run its servers. */
export const ORG_GAMES_PERMISSION = "deploy.manage";

/**
 * The shelf this user has open. An organization they are not a member of (the
 * cookie outlived the membership) lists nothing rather than falling back to the
 * personal shelf, so the page never shows one workspace's servers under
 * another's name.
 */
export async function openShelf(user: { id: string; isAdmin: boolean }): Promise<GameShelf & { member: boolean }> {
    const opened = await host.workspaceScope.currentShelf(user.id);
    if (!opened.orgId) return { orgId: null, canCreate: true, member: true };
    const access = await host.workspaceScope.orgAccess({ id: user.id, isAdmin: user.isAdmin }, opened.orgId);
    if (!access) return { orgId: opened.orgId, canCreate: false, member: false };
    return {
        orgId: opened.orgId,
        canCreate: hasOrgPermission(access.permissions, ORG_GAMES_PERMISSION),
        member: true
    };
}

/**
 * The install filter for one shelf. The personal shelf is what the user owns and
 * did not put on an organization; an organization's shelf is every server on it,
 * whoever created it. Servers shared one by one (`alsoIds`) stay visible on the
 * personal shelf, where sharing has always put them.
 */
export function shelfWhere(
    ownerId: string,
    shelf: { orgId: string | null; member?: boolean },
    alsoIds: readonly string[] = []
): Prisma.InstalledAppWhereInput {
    if (shelf.orgId) return shelf.member === false ? { id: { in: [] } } : { orgId: shelf.orgId };
    return {
        OR: [{ ownerId, orgId: null }, ...(alsoIds.length > 0 ? [{ id: { in: [...alsoIds] } }] : [])]
    };
}
