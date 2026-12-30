/**
 * Who may file a device of theirs (a NAS, a UPS) under a place.
 *
 * Owning the device says nothing about the place: a place belongs to a
 * workspace, and an account may be held to some of them. The rule is the one
 * the Places screens apply to that place - its organization's role (or the
 * house's `home.manage` for one that belongs to none), inside the account's
 * Places limit.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { hasOrgPermission } from "@polaris/core";
import { sessionCan, type SessionUser } from "@/lib/session";

/** How many places a picker offers. */
const MOST_PLACES = 200;

async function mayFile(user: SessionUser, place: { id: string; orgId: string | null }): Promise<boolean> {
    if (place.orgId) {
        const { orgAccess } = await import("@/lib/workspace-host");
        const access = await orgAccess({ id: user.id, isAdmin: user.isAdmin }, place.orgId);
        if (!access || !hasOrgPermission(access.permissions, "places.manage")) return false;
    } else if (!(await sessionCan(user, "home.manage"))) {
        return false;
    }
    if (user.isAdmin) return true;
    const { scopeFor } = await import("@/lib/access/resource-scopes");
    const limit = await scopeFor(user.id, "places");
    return !limit || Boolean(limit.get(place.id)?.has("edit"));
}

export async function mayFileUnderPlace(user: SessionUser, placeId: string): Promise<boolean> {
    const place = await prisma.place.findUnique({
        where: { id: placeId },
        select: { id: true, orgId: true }
    });
    return place ? mayFile(user, place) : false;
}

/** The places this account may file a device under. */
export async function placeChoices(user: SessionUser): Promise<{ id: string; name: string }[]> {
    const places = await prisma.place.findMany({
        select: { id: true, name: true, orgId: true },
        orderBy: { name: "asc" },
        take: MOST_PLACES
    });
    const allowed = await Promise.all(places.map((place) => mayFile(user, place)));
    return places.filter((_, at) => allowed[at]).map(({ id, name }) => ({ id, name }));
}
