/**
 * One person's company rules, read from their memberships and the stored
 * policies. The only place they are read for enforcement. Server-only.
 */

import * as rules from "./rules";
import { prisma } from "@polaris/db";
import { companyDb, type PolicyRow } from "./db";
import { principalsOf } from "@/lib/access/grants";

/** Everything a person counts as when a rule names a group. */
export interface Membership {
    userId: string;
    orgIds: string[];
    teamIds: string[];
    roleIds: string[];
}

export async function membershipOf(userId: string): Promise<Membership> {
    const [principals, memberships, owned] = await Promise.all([
        principalsOf(userId),
        prisma.organizationMember.findMany({
            where: { userId, suspendedAt: null },
            select: { orgId: true },
            take: 100
        }),
        prisma.organization.findMany({ where: { ownerId: userId }, select: { id: true }, take: 100 })
    ]);
    return {
        userId,
        orgIds: [...new Set([...memberships.map((row) => row.orgId), ...owned.map((row) => row.id)])],
        teamIds: [...principals.teamIds],
        roleIds: [...principals.roleIds]
    };
}

/** The `where` matching every row addressed to one of the person's groups. */
export function addressedTo(member: Membership): Record<string, unknown>[] {
    return [
        { scopeType: "everyone" },
        ...(member.orgIds.length ? [{ scopeType: "org", scopeId: { in: member.orgIds } }] : []),
        ...(member.teamIds.length ? [{ scopeType: "team", scopeId: { in: member.teamIds } }] : []),
        ...(member.roleIds.length ? [{ scopeType: "role", scopeId: { in: member.roleIds } }] : [])
    ];
}

/** A stored row that no longer reads allows nothing rather than everything. */
const CLOSED: rules.Policy = { providers: [], features: [], agents: [], maxEffort: "fast" };

const read = (row: PolicyRow): rules.Policy => {
    const parsed = rules.policySchema.safeParse(row.rules);
    return parsed.success ? parsed.data : CLOSED;
};

export function policyFrom(rows: readonly PolicyRow[]): rules.Policy {
    return rules.effectivePolicy(
        rows.filter((row) => row.scopeType !== "org").map(read),
        rows.filter((row) => row.scopeType === "org").map(read)
    );
}

/** What this person may use. Throws when the store cannot be read: the caller
 *  then answers no access, never full access. */
export async function companyPolicyFor(userId: string): Promise<rules.Policy> {
    const db = companyDb();
    // A client generated before these tables has never stored a rule in them.
    if (!db.polarAccessPolicy) return rules.UNRESTRICTED;
    // A deployment with no policy at all pays one small query and no more.
    const any = await db.polarAccessPolicy.findMany({ select: { id: true }, take: 1 });
    if (any.length === 0) return rules.UNRESTRICTED;
    const member = await membershipOf(userId);
    return policyFrom(await db.polarAccessPolicy.findMany({ where: { OR: addressedTo(member) }, take: 1000 }));
}

/** The sites this person's company rules keep Polar's browser off. */
export async function blockedSitesFor(userId: string): Promise<string[]> {
    return (await companyPolicyFor(userId)).blockedSites ?? [];
}
