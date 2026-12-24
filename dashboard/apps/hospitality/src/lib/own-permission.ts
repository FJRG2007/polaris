/**
 * Hospitality's own permissions as the host's checks take them.
 *
 * They come from the app's manifest (`polaris.catalog.permissionDefs`) and are
 * registered with the dashboard when the app is; core's `Permission` names only
 * the built-in ones, so a key is handed over through here and checked at
 * runtime like any other. Client-safe: no import beyond a type.
 *
 * `hospitality.use` and `hospitality.manage` are the two coarse permissions
 * every role, key and grant was stored with before the split. Each finer one
 * names exactly one of them as already granting it (`grantedBy` in the
 * manifest), and is asked only where that coarse one used to be, so a stored
 * grant keeps exactly the reach it had: nothing more, nothing less.
 */

import type { Permission } from "@polaris/core";

/** Granted by `hospitality.use`: the floor's work, open to a linked device too. */
export const BY_USE = [
    "hospitality.menu.read",
    "hospitality.menu.availability",
    "hospitality.orders.read",
    "hospitality.orders.write",
    "hospitality.payments.write",
    "hospitality.refunds",
    "hospitality.clock",
    "hospitality.reservations.read",
    "hospitality.reservations.write",
    "hospitality.customers.read",
    "hospitality.customers.write",
    "hospitality.printing.jobs",
    "hospitality.venues.read"
] as const;

/** Granted by `hospitality.manage`: running the venue, never open to a device. */
export const BY_MANAGE = [
    "hospitality.menu.write",
    "hospitality.cash.read",
    "hospitality.cash.write",
    "hospitality.reports.read",
    "hospitality.staff.read",
    "hospitality.staff.write",
    "hospitality.customers.manage",
    "hospitality.stock.read",
    "hospitality.stock.write",
    "hospitality.floor.write",
    "hospitality.settings.read",
    "hospitality.settings.write"
] as const;

export type FloorPermission = (typeof BY_USE)[number];
export type VenuePermission = (typeof BY_MANAGE)[number];
export type LegacyPermission = "hospitality.use" | "hospitality.manage";
export type HospitalityPermission = FloorPermission | VenuePermission | LegacyPermission;

const FLOOR: ReadonlySet<string> = new Set(BY_USE);
const VENUE: ReadonlySet<string> = new Set(BY_MANAGE);

/** Whether a linked device may be the one asking: only the floor's work. */
export function isFloorPermission(permission: HospitalityPermission): permission is FloorPermission {
    return FLOOR.has(permission) || permission === "hospitality.use";
}

/** The grants that satisfy `permission`: itself, then the coarse one stored before the split. */
export function granting(permission: HospitalityPermission): readonly HospitalityPermission[] {
    if (FLOOR.has(permission)) return [permission, "hospitality.use"];
    if (VENUE.has(permission)) return [permission, "hospitality.manage"];
    return [permission];
}

export function own(permission: HospitalityPermission): Permission {
    return permission as string as Permission;
}
