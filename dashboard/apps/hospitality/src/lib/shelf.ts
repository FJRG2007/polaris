/**
 * Which venues the open workspace lists, and whether this person may assign
 * them to it.
 *
 * A venue belongs to one organization (`orgId`) or to none. A venue with none
 * is every venue made before venues could belong to an organization: it stays
 * listed and usable on every shelf, exactly as before, until a manager assigns
 * it in the venue's settings. A venue that belongs to an organization is listed
 * only while that organization is open, to its members.
 *
 * A linked device is not scoped here: it is held to the one venue it was linked
 * to, whatever shelf the person who linked it has open.
 */

import type { Actor } from "./audit";
import { host } from "@polaris/app-host";
import type { Prisma } from "@polaris/db";
import { hasOrgPermission } from "@polaris/core";

export interface VenueShelf {
    /** The open organization, or null for the personal shelf. */
    readonly orgId: string | null;
    /** The open organization's name; "" for the personal shelf. */
    readonly orgName: string;
    /** False when the open organization is one this person no longer belongs to. */
    readonly member: boolean;
    /** Whether this person may add venues to the open organization or assign one to it. */
    readonly canManage: boolean;
}

/** The permission an organization role needs to add or assign its venues. */
export const ORG_VENUES_PERMISSION = "hospitality.manage";

/** The shelf this person has open; null for a linked device, which is never scoped by shelf. */
export async function openVenueShelf(actor: Actor): Promise<VenueShelf | null> {
    if (actor.device) return null;
    const opened = await host.workspaceScope.currentShelf(actor.id);
    if (!opened.orgId) return { orgId: null, orgName: "", member: true, canManage: true };
    const access = await host.workspaceScope.orgAccess({ id: actor.id, isAdmin: actor.isAdmin === true }, opened.orgId);
    const orgName = opened.orgName ?? "";
    if (!access) return { orgId: opened.orgId, orgName, member: false, canManage: false };
    return { orgId: opened.orgId, orgName, member: true, canManage: hasOrgPermission(access.permissions, ORG_VENUES_PERMISSION) };
}

/**
 * The venue filter for one shelf: the venues with no organization always, plus
 * the open organization's for a member of it. Empty for a device (unscoped).
 */
export function venueShelfWhere(shelf: VenueShelf | null): Prisma.HospitalityVenueWhereInput {
    if (!shelf) return {};
    if (!shelf.orgId || !shelf.member) return { orgId: null };
    return { OR: [{ orgId: null }, { orgId: shelf.orgId }] };
}

/** The organization a new venue made on this shelf belongs to. */
export function stampOrg(shelf: VenueShelf | null): string | null {
    return shelf && shelf.member ? shelf.orgId : null;
}

/**
 * Whether a venue may be assigned to `orgId` from this shelf: to no
 * organization always, to the open one only by a member who manages its venues.
 */
export function mayAssign(shelf: VenueShelf | null, orgId: string | null): boolean {
    if (orgId === null) return true;
    return !!shelf && shelf.member && shelf.canManage && shelf.orgId === orgId;
}
