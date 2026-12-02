/**
 * The workspace scope as an installable app reads it (host API 1.7): the shelf
 * the reader works from - their own, or one organization's, with the
 * membership re-checked on every read - and what their role in that
 * organization holds. Names no app: any app that keeps a personal and an
 * organization shelf (Finance) takes these instead of a host service of its own.
 *
 * Server-only.
 */

import { resolveScope } from "@/lib/workspace-scope";
import type { SessionUser } from "@/lib/session";
import { resolveOrgAccess, type OrgActor } from "@/lib/orgs/org-service";

/** The shelf open in this request: an organization, or the reader's own (null). */
export interface WorkspaceShelf {
    readonly orgId: string | null;
    readonly orgName: string | null;
}

export async function currentShelf(userId: string): Promise<WorkspaceShelf> {
    const { org } = await resolveScope(userId);
    return { orgId: org?.id ?? null, orgName: org?.name ?? null };
}

/**
 * What this account's role holds in one organization, or null when it is not
 * theirs to see. `role` is null for the owner; the wildcard comes back as is,
 * and `hasOrgPermission` from `@polaris/core` reads it.
 */
export async function orgAccess(
    actor: OrgActor,
    orgId: string
): Promise<{ readonly role: string | null; readonly permissions: readonly string[] } | null> {
    const access = await resolveOrgAccess(actor, orgId);
    if (!access) return null;
    return { role: access.isOwner ? null : access.role, permissions: access.permissions };
}

/**
 * The account behind a user id, when it may still act: not deleted, banned or
 * switched off. For an app answering a search or a job on somebody's behalf,
 * which then checks its own permission on it. Null otherwise.
 */
export async function activeAccount(userId: string): Promise<SessionUser | null> {
    const { isUuid } = await import("@/lib/uuid");
    if (!isUuid(userId)) return null;
    const { prisma } = await import("@polaris/db");
    const found = await prisma.user.findFirst({ where: { id: userId, bannedAt: null, disabledAt: null }, select: { id: true, email: true, name: true, isAdmin: true } });
    return found ? { ...found, sessionId: "" } : null;
}
