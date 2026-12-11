/**
 * Which agent sessions, scheduled tasks and organization environments the open
 * workspace shows, and whether this person may start or change them there.
 *
 * Each is on the personal shelf (`orgId` null, which is everything made before
 * agents could belong to an organization) or on one organization's. The
 * personal shelf is agents as they have always been, so nothing started before
 * this moves; an organization's shelf holds what was started while it was open.
 *
 * Server-only.
 */

import { hasOrgPermission } from "@polaris/core";
import { currentShelf, orgAccess } from "@/lib/workspace-host";

export interface AgentShelf {
    /** The organization whose work is listed, or null for the personal shelf. */
    readonly orgId: string | null;
    /** False when the open organization is one this person no longer belongs to. */
    readonly member: boolean;
    /** Whether this person may start sessions and save scheduled tasks on this shelf. */
    readonly canManage: boolean;
}

/** The permission an organization role needs to start its agent work. */
export const ORG_AGENTS_PERMISSION = "agents.manage";

/**
 * The shelf this user has open. An organization they are not a member of (the
 * cookie outlived the membership) lists nothing rather than falling back to the
 * personal shelf, so one workspace's sessions never show under another's name.
 */
export async function openAgentShelf(user: { id: string; isAdmin: boolean }): Promise<AgentShelf> {
    const opened = await currentShelf(user.id);
    if (!opened.orgId) return { orgId: null, member: true, canManage: true };
    const access = await orgAccess({ id: user.id, isAdmin: user.isAdmin }, opened.orgId);
    if (!access) return { orgId: opened.orgId, member: false, canManage: false };
    return { orgId: opened.orgId, member: true, canManage: hasOrgPermission(access.permissions, ORG_AGENTS_PERMISSION) };
}

/**
 * The `orgId` filter for one shelf, or null when the shelf lists nothing (an
 * organization this person left).
 */
export function agentShelfOrg(shelf: AgentShelf): { orgId: string | null } | null {
    return shelf.member ? { orgId: shelf.orgId ?? null } : null;
}

/** Whether a row stored with `orgId` is on this shelf. */
export function onAgentShelf(shelf: AgentShelf, orgId: string | null | undefined): boolean {
    return shelf.member && (shelf.orgId ?? null) === (orgId ?? null);
}
