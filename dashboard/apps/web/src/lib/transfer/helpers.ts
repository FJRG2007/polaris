/**
 * The pieces every adapter builds on: who holds what permission, whether a move
 * changes anything, and dropping the shares that only made sense under the old
 * owner.
 */

import * as core from "@polaris/core";
import { userHasPermission } from "@polaris/auth";
import { resolveOrgAccess, type OrgActor } from "@/lib/orgs/org-service";
import type { Tx } from "./adapter";
import type { TransferDestination, TransferImpact } from "./kinds";

/** The organization a destination names, or null for a person's own account. */
export function destinationOrgId(destination: TransferDestination): string | null {
    return destination.type === "org" ? destination.orgId : null;
}

/** Whether the thing already belongs to the destination. */
export function isSameOwner(
    subject: { readonly orgId: string | null; readonly userId: string | null },
    destination: TransferDestination
): boolean {
    if (destination.type === "org") return subject.orgId === destination.orgId;
    return subject.orgId === null && subject.userId === destination.userId;
}

/** A role's grants in one organization; the owner and an instance administrator hold everything. */
export async function holdsInOrg(
    actor: OrgActor,
    orgId: string,
    permission: string
): Promise<boolean> {
    const access = await resolveOrgAccess(actor, orgId);
    return (
        access !== null &&
        core.hasOrgPermission(access.permissions, permission as core.OrgPermission)
    );
}

/** Whether the actor owns the organization (or administers the instance). */
export async function ownsOrg(actor: OrgActor, orgId: string): Promise<boolean> {
    const access = await resolveOrgAccess(actor, orgId);
    return access?.isOwner === true;
}

/** A Polaris permission held globally by the account. */
export async function holdsGlobally(actor: OrgActor, permission: string): Promise<boolean> {
    if (actor.isAdmin) return true;
    return userHasPermission(actor.id, permission as core.Permission);
}

/** Share kinds that name a team or a role of an organization. They mean nothing
 *  under a different owner; shares to individual people are kept. */
const ORG_ONLY_PRINCIPALS = ["team", "role"];

/** How many of a thing's shares name an organization's teams or roles. */
export function countOrgShares(db: Tx, subjectType: string, subjectId: string): Promise<number> {
    return db.accessGrant.count({
        where: { subjectType, subjectId, principalType: { in: ORG_ONLY_PRINCIPALS } }
    });
}

/** Remove them, when the owning organization is changing. Returns how many went. */
export async function dropOrgShares(
    db: Tx,
    subjectType: string,
    subjectId: string
): Promise<number> {
    const done = await db.accessGrant.deleteMany({
        where: { subjectType, subjectId, principalType: { in: ORG_ONLY_PRINCIPALS } }
    });
    return done.count;
}

/** Point the shares that stay at the thing's new owning organization (null for a person). */
export async function restampShares(
    db: Tx,
    subjectType: string,
    subjectId: string,
    orgId: string | null
): Promise<void> {
    await db.accessGrant.updateMany({ where: { subjectType, subjectId }, data: { orgId } });
}

/** Line by line, the sum of several impacts. */
export function sumImpacts(parts: readonly TransferImpact[]): TransferImpact {
    const add = (pick: (impact: TransferImpact) => TransferImpact["moves"]) => {
        const totals = new Map<string, number>();
        for (const part of parts)
            for (const line of pick(part))
                totals.set(line.key, (totals.get(line.key) ?? 0) + line.count);
        return [...totals].map(([key, count]) => ({ key, count }));
    };
    return { moves: add((impact) => impact.moves), drops: add((impact) => impact.drops) };
}
