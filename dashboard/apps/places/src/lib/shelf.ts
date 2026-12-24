/**
 * Which places the open workspace shows, and whether this person may change them.
 *
 * A place is on the personal shelf (`orgId` null, which is every place made
 * before places could belong to an organization) or on one organization's. The
 * personal shelf is the Places install as it has always been, so nothing set up
 * before this moves; an organization's shelf holds the places made while it
 * was open.
 */

import { host } from "@polaris/app-host";
import type { Prisma } from "@polaris/db";
import { hasOrgPermission } from "@polaris/core";

export interface PlaceShelf {
    /** The organization whose places are listed, or null for the personal shelf. */
    readonly orgId: string | null;
    /** False when the open organization is one this person no longer belongs to. */
    readonly member: boolean;
    /** Whether this person may add, edit or remove a place on this shelf. */
    readonly canManage: boolean;
}

/** The permission an organization role needs to add or change its places. */
export const ORG_PLACES_PERMISSION = "places.manage";

/**
 * The shelf this user has open. An organization they are not a member of (the
 * cookie outlived the membership) lists nothing rather than falling back to the
 * personal shelf, so one workspace's places never show under another's name.
 */
export async function openPlaceShelf(user: { id: string; isAdmin: boolean }): Promise<PlaceShelf> {
    const opened = await host.workspaceScope.currentShelf(user.id);
    if (!opened.orgId) return { orgId: null, member: true, canManage: true };
    const access = await host.workspaceScope.orgAccess({ id: user.id, isAdmin: user.isAdmin }, opened.orgId);
    if (!access) return { orgId: opened.orgId, member: false, canManage: false };
    return { orgId: opened.orgId, member: true, canManage: hasOrgPermission(access.permissions, ORG_PLACES_PERMISSION) };
}

/** The place filter for one shelf. */
export function placeShelfWhere(shelf: PlaceShelf): Prisma.PlaceWhereInput {
    if (!shelf.orgId) return { orgId: null };
    return shelf.member ? { orgId: shelf.orgId } : { id: { in: [] } };
}

/** Whether a place stored with `orgId` is on this shelf. */
export function onShelf(shelf: PlaceShelf, orgId: string | null): boolean {
    return shelf.member && (shelf.orgId ?? null) === (orgId ?? null);
}
