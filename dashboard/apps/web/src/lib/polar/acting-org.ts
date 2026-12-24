/**
 * The organization a Polar write acts for, and whether its author may set that
 * organization's Polar rules.
 *
 * The acting organization is the shelf the person is working from
 * (`resolveScope`), which re-checks the roster on every request: a stale cookie
 * naming an organization they left resolves to their own shelf. Setting rules
 * is the organization permission `polar.manage`, the same check the Polar tab
 * of the organization's settings is drawn from.
 *
 * Server-only.
 */

import * as core from "@polaris/core";
import { prisma } from "@polaris/db";
import { resolveScope } from "@/lib/workspace-scope";
import { resolveOrgAccess } from "@/lib/orgs/org-service";

/** The organization whose shelf this person is on, confirmed on its roster;
 *  null on their own shelf. */
export async function actingOrgId(userId: string): Promise<string | null> {
    return (await resolveScope(userId)).org?.id ?? null;
}

/** Whether this person holds `polar.manage` in the organization. */
export async function mayManageOrgPolar(
    actor: { id: string; isAdmin: boolean },
    orgId: string
): Promise<boolean> {
    const access = await resolveOrgAccess({ id: actor.id, isAdmin: actor.isAdmin }, orgId);
    return access !== null && core.hasOrgPermission(access.permissions, "polar.manage");
}

/** Most people told about one organization key; its owner and admins are few. */
const ORG_RECIPIENTS_MOST = 200;

/**
 * Who hears about an organization's provider key (an expiry, a budget
 * crossing): its owner and the members holding its admin role. Never the
 * deployment's administrators: the key is the organization's business.
 */
export async function orgKeyRecipients(orgId: string): Promise<string[]> {
    const [org, admins] = await Promise.all([
        prisma.organization.findUnique({ where: { id: orgId }, select: { ownerId: true } }),
        prisma.organizationMember.findMany({
            where: { orgId, role: "admin", suspendedAt: null, restricted: false },
            select: { userId: true },
            take: ORG_RECIPIENTS_MOST
        })
    ]);
    if (!org) return [];
    return [...new Set([org.ownerId, ...admins.map((row) => row.userId)])];
}
