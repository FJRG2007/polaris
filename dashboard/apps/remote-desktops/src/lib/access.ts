/**
 * Which shelf the caller has open, and what they may do with a computer of an
 * organization.
 *
 * The shelf is Polaris's workspace scope, the same one Finance follows: the
 * caller's own (personal computers) or one organization's. A computer belongs
 * to the organization it was added in; null is personal, which is also every
 * computer added before shelves existed. Managing an organization's computers
 * needs both the Polaris permission and the organization's
 * `remote-desktops.manage` from the caller's role there. Membership is read live
 * on every check, so somebody removed from an organization loses its computers
 * even through a share they were given before.
 *
 * Server-only.
 */

import { own } from "./own-permission";
import { host } from "@polaris/app-host";
import { RemoteRefusal } from "./outcome";
import { hasOrgPermission } from "@polaris/core";

type SessionUser = Awaited<ReturnType<typeof host.session.requireUser>>;

export interface Shelf {
    /** The open organization, or null for the caller's own computers. */
    readonly orgId: string | null;
    /** Whether the caller manages the computers on this shelf. */
    readonly manager: boolean;
    /** Whether the caller's role there lets them see every computer on it,
     *  not only the ones shared with them. Always true for a manager. */
    readonly seesAll: boolean;
    /** Whether the caller's role there opens every computer on it. */
    readonly connects: boolean;
}

/** The organization's own grant for managing its computers. */
const ORG_MANAGE = "remote-desktops.manage";
/** Opening any of the organization's computers. Seeing them comes with it. */
export const ORG_CONNECT = "remote-desktops.connect";
/** Seeing every one of the organization's computers in the list. */
const ORG_VIEW = "remote-desktops.view";

/** The org permissions that reach each capability on every computer of an
 *  organization, for `host.accessGrants.orgResourceAccess`. */
export const ROLE_REACHES = {
    view: [ORG_VIEW, ORG_CONNECT, ORG_MANAGE],
    connect: [ORG_CONNECT, ORG_MANAGE]
} as const;

function globalManage(user: SessionUser): Promise<boolean> {
    return host.session.sessionCan(user, own("remote-desktops.manage"));
}

/** The caller's role permissions in an organization, or null when they are not a member. */
export async function orgPermissions(user: SessionUser, orgId: string): Promise<readonly string[] | null> {
    const access = await host.workspaceScope.orgAccess({ id: user.id, isAdmin: user.isAdmin }, orgId);
    return access ? access.permissions : null;
}

/** The shelf the caller has open; refused when it is an organization they no longer belong to. */
export async function currentShelf(user: SessionUser): Promise<Shelf> {
    const [opened, manage] = await Promise.all([host.workspaceScope.currentShelf(user.id), globalManage(user)]);
    if (!opened.orgId) return { orgId: null, manager: manage, seesAll: manage, connects: manage };
    const permissions = await orgPermissions(user, opened.orgId);
    if (!permissions) throw new RemoteRefusal("errors.notMember");
    const manager = manage && hasOrgPermission(permissions, ORG_MANAGE);
    return {
        orgId: opened.orgId,
        manager,
        seesAll: manager || ROLE_REACHES.view.some((permission) => hasOrgPermission(permissions, permission)),
        connects: manager || ROLE_REACHES.connect.some((permission) => hasOrgPermission(permissions, permission))
    };
}

/** Whether the caller manages a computer of `orgId` (null: personal), whatever shelf is open. */
export async function managesIn(user: SessionUser, orgId: string | null): Promise<boolean> {
    if (!(await globalManage(user))) return false;
    if (!orgId) return true;
    const permissions = await orgPermissions(user, orgId);
    return permissions !== null && hasOrgPermission(permissions, ORG_MANAGE);
}

/** Whether the caller belongs to `orgId`, now; a personal computer (null) belongs to nobody's organization. */
export async function memberOf(user: SessionUser, orgId: string | null): Promise<boolean> {
    if (!orgId) return true;
    return (await orgPermissions(user, orgId)) !== null;
}
