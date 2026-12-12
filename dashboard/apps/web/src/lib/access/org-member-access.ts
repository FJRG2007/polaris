/**
 * What one person reaches among an organization's things, and why: every live
 * share of one of its things addressed to them by name, to a team of theirs or
 * to their role. Drawn by the People page's per-person access panel, worded by
 * `wordGrants` the same way the outside collaborators are.
 *
 * Bounded and filtered in the database: one read for the person's teams and role
 * in this organization, one for the grants (indexed on `orgId`), one per kind
 * for the names. Server-only.
 */

import { prisma } from "@polaris/db";
import { subjectNames } from "@/lib/access/org-resources";

/** The most grants one person's panel is drawn from. */
export const MEMBER_GRANTS_MAX = 200;

/** One share of the organization's things this person holds, and through whom. */
export interface MemberGrantView {
    readonly grantId: string;
    readonly subject: string;
    readonly subjectId: string;
    readonly name: string | null;
    readonly capability: string;
    /** Addressed to them by name, to one of their teams, or to their role. */
    readonly via: "person" | "team" | "role";
    /** The team's or the role's name; null for a share to the person. */
    readonly viaName: string | null;
}

export async function memberGrants(orgId: string, userId: string): Promise<MemberGrantView[]> {
    const [membership, teams] = await Promise.all([
        prisma.organizationMember.findUnique({
            where: { orgId_userId: { orgId, userId } },
            select: { role: true, suspendedAt: true }
        }),
        prisma.teamMember.findMany({
            where: { userId, team: { orgId } },
            select: { team: { select: { id: true, name: true } } }
        })
    ]);
    const role =
        membership && !membership.suspendedAt
            ? await prisma.orgRole.findUnique({
                  where: { orgId_slug: { orgId, slug: membership.role } },
                  select: { id: true, name: true }
              })
            : null;
    const teamNames = new Map(teams.map((row) => [row.team.id, row.team.name]));

    const now = new Date();
    const rows = await prisma.accessGrant.findMany({
        where: {
            orgId,
            AND: [
                { OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
                {
                    OR: [
                        { principalType: "user", principalId: userId },
                        ...(teamNames.size > 0
                            ? [
                                  {
                                      principalType: "team",
                                      principalId: { in: [...teamNames.keys()] }
                                  }
                              ]
                            : []),
                        ...(role ? [{ principalType: "role", principalId: role.id }] : [])
                    ]
                }
            ]
        },
        select: {
            id: true,
            subjectType: true,
            subjectId: true,
            capability: true,
            principalType: true,
            principalId: true
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: MEMBER_GRANTS_MAX
    });
    const names = await subjectNames(
        rows.map((row) => ({ subject: row.subjectType, subjectId: row.subjectId }))
    );
    return rows.map((row) => ({
        grantId: row.id,
        subject: row.subjectType,
        subjectId: row.subjectId,
        name: names.get(`${row.subjectType}:${row.subjectId}`) ?? null,
        capability: row.capability,
        via:
            row.principalType === "team"
                ? "team"
                : row.principalType === "role"
                  ? "role"
                  : "person",
        viaName:
            row.principalType === "team"
                ? (teamNames.get(row.principalId) ?? null)
                : row.principalType === "role"
                  ? (role?.name ?? null)
                  : null
    }));
}
