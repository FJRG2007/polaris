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
import { adoptVenueCatalog } from "./catalog-owner";
import { host } from "@polaris/app-host";
import { HospitalityRefusal } from "./outcome";
import { hasOrgPermission } from "@polaris/core";
import { prisma, type Prisma } from "@polaris/db";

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

/**
 * The shelf of a caller known only by user id - an API key, an MCP client, a
 * feed read. They carry no open workspace, so this is the personal shelf: the
 * venues that belong to no organization. An account that may not act gets the
 * personal shelf too - never the unscoped one a device has.
 */
export async function shelfForUser(userId: string): Promise<VenueShelf> {
    const personal: VenueShelf = { orgId: null, orgName: "", member: true, canManage: true };
    const account = await host.workspaceScope.activeAccount(userId);
    if (!account) return personal;
    return (await openVenueShelf({ id: account.id, name: account.name ?? "", isAdmin: account.isAdmin === true })) ?? personal;
}

/** Whether one venue is on this shelf; a device's null shelf passes every venue. */
export async function venueIsOnShelf(shelf: VenueShelf | null, venueId: string): Promise<boolean> {
    if (!shelf) return true;
    const found = await prisma.hospitalityVenue.findFirst({ where: { id: venueId, ...venueShelfWhere(shelf) }, select: { id: true } });
    return found !== null;
}

/**
 * Refuses a venue opened by id that the open workspace does not list - another
 * organization's - as if it did not exist. A venue with no organization stays
 * reachable from every shelf; a device is already held to its own venue.
 */
export async function venueOnShelf(actor: Actor, venueId: string): Promise<void> {
    if (actor.device) return;
    if (!(await venueIsOnShelf(await openVenueShelf(actor), venueId))) throw new HospitalityRefusal("orders.gone");
    await adoptVenueCatalog(venueId);
}

/** The most venues one shelf's id list carries into a filter. */
const SHELF_VENUES_MAX = 5_000;

/**
 * The ids of the venues on this shelf, for a read of rows that carry only a
 * `venueId` (orders, invoices). Null for a device's shelf: no filter at all.
 */
export async function shelfVenueIds(shelf: VenueShelf | null): Promise<string[] | null> {
    if (!shelf) return null;
    const rows = await prisma.hospitalityVenue.findMany({ where: venueShelfWhere(shelf), select: { id: true }, take: SHELF_VENUES_MAX });
    return rows.map((row) => row.id);
}

/**
 * The filter for rows that carry a `venueId`, read for a caller known by user
 * id: the venue asked for when it is on their shelf, else every venue on it. A
 * venue off the shelf - another organization's - matches nothing.
 */
export async function venueFilter(venueId: string | null, userId: string): Promise<{ venueId: string | { in: string[] } }> {
    const shelf = await shelfForUser(userId);
    if (venueId) return { venueId: (await venueIsOnShelf(shelf, venueId)) ? venueId : { in: [] } };
    return { venueId: { in: (await shelfVenueIds(shelf)) ?? [] } };
}
