/**
 * How an action answers: what it made, or one sentence the person can act on.
 *
 * Only a `HospitalityRefusal` reaches the screen as written. Anything else is
 * logged and replaced with a generic sentence, because those name internals,
 * and marked `retry`: it is a failure on this side (the database restarting
 * under an update, say), not an answer about the order, so a handheld keeps
 * the write queued instead of dropping it.
 *
 * Server-only.
 */

import { hospitalityT } from "./i18n";
import { host } from "@polaris/app-host";
import { prisma } from "@polaris/db";
import { cookies } from "next/headers";
import type { Actor } from "./audit";
import { openVenueShelf, stampOrg } from "./shelf";
import { asCatalogOwner, venueCatalogOwner } from "./catalog-owner";
import { deviceFromToken } from "./devices";
import { DEVICE_COOKIE } from "../model/device-link";
import { roleAllows, type DeviceCapability } from "../model/device-roles";
import type { HospitalityKey } from "../../messages";
import { isFloorPermission, own, type FloorPermission, type HospitalityPermission, type VenuePermission } from "./own-permission";

export type Outcome<T> =
    | ({ readonly ok: true } & T)
    | { readonly ok: false; readonly error: string; readonly retry?: true };

/** What each kind of work needs. Admin holds all of them. */
export type { HospitalityPermission };

export class HospitalityRefusal extends Error {
    constructor(readonly key: HospitalityKey, readonly values?: Record<string, string | number>) {
        super(key);
    }
}

/**
 * Run `work` as whoever is calling. A floor action (one `hospitality.use`
 * grants) names the kind
 * of work it is, so a linked device whose role does not include it is refused
 * before anything is read (a handheld never reaches the kitchen tickets).
 */
export async function outcome<T extends object>(permission: VenuePermission, work: (user: Actor) => Promise<T>): Promise<Outcome<T>>;
/**
 * A venue action a linked device may also run when its role includes
 * `capability` (the register on the till). A signed-in person still needs
 * `permission`.
 */
export async function outcome<T extends object>(permission: VenuePermission, work: (user: Actor) => Promise<T>, capability: DeviceCapability): Promise<Outcome<T>>;
export async function outcome<T extends object>(permission: FloorPermission, work: (user: Actor) => Promise<T>, capability: DeviceCapability): Promise<Outcome<T>>;
/**
 * A linked device's own settings, whatever its role (a customer screen too).
 * `work` decides what it may change - its role only behind a manager's PIN.
 */
export async function outcome<T extends object>(permission: FloorPermission, work: (user: Actor) => Promise<T>): Promise<Outcome<T>>;
export async function outcome<T extends object>(
    permission: HospitalityPermission,
    work: (user: Actor) => Promise<T>,
    capability?: DeviceCapability
): Promise<Outcome<T>> {
    try {
        const user = await actorFor(permission, capability);
        return { ok: true, ...(await asCatalogOwner(await defaultOwner(user), () => work(user))) };
    } catch (caught) {
        if (caught instanceof HospitalityRefusal) {
            return { ok: false, error: (await hospitalityT())(caught.key, caught.values) };
        }
        if (caught instanceof Error && /NEXT_(REDIRECT|NOT_FOUND)/.test(caught.message)) throw caught;
        console.error("polaris: a hospitality action failed:", caught);
        return { ok: false, error: (await hospitalityT())("errors.generic"), retry: true };
    }
}

/** The catalog work starts on, until it names a venue: a device's venue's, else the open shelf's. */
async function defaultOwner(user: Actor) {
    if (user.device) return user.venueId ? venueCatalogOwner(user.venueId) : null;
    return host.workspaceScope?.currentShelf !== undefined ? stampOrg(await openVenueShelf(user)) : null;
}

/**
 * Who is acting. A linked device (its token in an httpOnly cookie) can take
 * orders and payments for its venue and nothing else: never a manage action
 * that names no capability (the register names `till`), never another app,
 * never the session of whoever linked it - and, given a `capability`, only
 * when its role includes it. Without one (the live channel)
 * any role is let in, for reading its own venue's change signal.
 */
export async function actorFor(permission: HospitalityPermission, capability?: DeviceCapability): Promise<Actor> {
    // A venue action names a capability only when a device may run it too.
    if (isFloorPermission(permission) || capability) {
        const token = (await cookies()).get(DEVICE_COOKIE)?.value;
        const device = token ? await deviceFromToken(token) : null;
        if (device) {
            if (capability && !roleAllows(device.role, capability)) throw new HospitalityRefusal("devices.notAllowed");
            // The person serving on it names the orders; otherwise the device does.
            return device.staff
                ? { id: device.id, name: device.staff.name, device: true, venueId: device.venueId, role: device.role, staffId: device.staff.id }
                : { id: device.id, name: device.name, device: true, venueId: device.venueId, role: device.role };
        }
    }
    const user = await host.session.requirePermission(own(permission));
    const barred = await barredVenues({ id: user.id, isAdmin: user.isAdmin === true });
    return { id: user.id, name: user.name ?? "", isAdmin: user.isAdmin, ...(barred ? { barred } : {}) };
}

/** The venues that belong to an organization this person is not a member of; null for none. */
async function barredVenues(user: { id: string; isAdmin: boolean }): Promise<Set<string> | null> {
    const scope = host.workspaceScope;
    if (!scope) return null;
    const owned = await prisma.hospitalityVenue.findMany({
        where: { orgId: { not: null } },
        select: { id: true, orgId: true },
        take: 5_000
    });
    if (owned.length === 0) return null;
    const orgs = [...new Set(owned.map((v) => v.orgId!))];
    const access = await Promise.all(orgs.map((orgId) => scope.orgAccess(user, orgId)));
    const mine = new Set(orgs.filter((_, i) => access[i]));
    return new Set(owned.filter((v) => !mine.has(v.orgId!)).map((v) => v.id));
}

export async function invalid(): Promise<{ readonly ok: false; readonly error: string }> {
    return { ok: false, error: (await hospitalityT())("errors.checkInput") };
}
