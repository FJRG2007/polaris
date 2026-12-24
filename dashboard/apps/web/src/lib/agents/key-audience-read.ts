/**
 * The server half of "Available to" (`key-audience.ts`): what one person is a
 * member of, the choices an owner's audience picker offers, and the check a
 * write makes that every listed id belongs to that owner.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { isOrgOwner, type KeyOwner } from "@/lib/agents/key-owner";
import { audienceAdmits, type KeyAudience, type Membership } from "@/lib/agents/key-audience";

/** Most memberships of one kind read for one person; far past any real one. */
const MEMBERSHIPS_READ = 1_000;

/** What this person is a member of, in five indexed reads. */
export async function membershipOf(userId: string): Promise<Membership> {
    const [groups, roles, teams, members, owned] = await Promise.all([
        prisma.groupMember.findMany({
            where: { userId },
            select: { groupId: true },
            take: MEMBERSHIPS_READ
        }),
        prisma.userRole.findMany({
            where: { userId },
            select: { roleId: true },
            take: MEMBERSHIPS_READ
        }),
        prisma.teamMember.findMany({
            where: { userId },
            select: { teamId: true },
            take: MEMBERSHIPS_READ
        }),
        prisma.organizationMember.findMany({
            where: { userId },
            select: { orgId: true, role: true, restricted: true, suspendedAt: true },
            take: MEMBERSHIPS_READ
        }),
        prisma.organization.findMany({
            where: { ownerId: userId },
            select: { id: true },
            take: MEMBERSHIPS_READ
        })
    ]);
    return {
        groups: new Set(groups.map((row) => row.groupId)),
        roles: new Set(roles.map((row) => row.roleId)),
        teams: new Set(teams.map((row) => row.teamId)),
        orgRoles: new Map(members.map((row) => [row.orgId, row.role] as const)),
        ownedOrgs: new Set(owned.map((row) => row.id)),
        restrictedOrgs: new Set(
            members
                .filter((row) => row.restricted || row.suspendedAt !== null)
                .map((row) => row.orgId)
        )
    };
}

/** One choice in the audience picker. */
export interface AudienceChoice {
    id: string;
    name: string;
}

/** The lists an audience holds. */
export type AudienceKind = keyof KeyAudience;

/** Which lists an owner's keys may be restricted by: the deployment's groups,
 *  roles and any team for a deployment key, the organization's own teams and
 *  roles for an organization key, none for an account's. */
export function audienceKindsFor(owner: KeyOwner): AudienceKind[] {
    if (typeof owner === "string") return [];
    return isOrgOwner(owner) ? ["teams", "orgRoles"] : ["groups", "roles", "teams"];
}

/** One page of a picker's choices. */
export interface AudiencePage {
    items: AudienceChoice[];
    next: string | null;
}

/** Choices one picker page holds. */
export const AUDIENCE_PAGE = 30;

/**
 * One page of the choices a picker offers for one list, narrowed by name on
 * the server and paged by name then id. Empty for a list the owner cannot use.
 */
export async function searchAudience(
    owner: KeyOwner,
    kind: AudienceKind,
    query: string,
    cursor: string | null
): Promise<AudiencePage> {
    if (!audienceKindsFor(owner).includes(kind)) return { items: [], next: null };
    const skip = cursor ? Math.max(0, Number.parseInt(cursor, 10) || 0) : 0;
    const name = query ? { name: { contains: query, mode: "insensitive" as const } } : {};
    const page = {
        orderBy: [{ name: "asc" as const }, { id: "asc" as const }],
        skip,
        take: AUDIENCE_PAGE + 1
    };
    const orgId = isOrgOwner(owner) ? owner.orgId : null;
    let rows: AudienceChoice[];
    if (kind === "groups") {
        rows = await prisma.group.findMany({
            where: name,
            select: { id: true, name: true },
            ...page
        });
    } else if (kind === "roles") {
        rows = await prisma.role.findMany({
            where: name,
            select: { id: true, name: true },
            ...page
        });
    } else if (kind === "teams") {
        const teams = await prisma.team.findMany({
            where: { ...name, ...(orgId ? { orgId } : {}) },
            select: { id: true, name: true, org: { select: { name: true } } },
            ...page
        });
        rows = teams.map((team) => ({
            id: team.id,
            name: orgId ? team.name : `${team.org.name} / ${team.name}`
        }));
    } else {
        const roles = await prisma.orgRole.findMany({
            where: { ...name, orgId: orgId ?? undefined },
            select: { id: true, slug: true, name: true },
            ...page
        });
        rows = roles.map((role) => ({ id: role.slug, name: role.name }));
    }
    const more = rows.length > AUDIENCE_PAGE;
    return {
        items: rows.slice(0, AUDIENCE_PAGE),
        next: more ? String(skip + AUDIENCE_PAGE) : null
    };
}

/** The names of the ids an audience holds, so a dialog opens with its chips
 *  named. An id that no longer exists is left out. */
export async function audienceLabels(
    owner: KeyOwner,
    audience: KeyAudience
): Promise<Record<string, string>> {
    const orgId = isOrgOwner(owner) ? owner.orgId : null;
    const [groups, roles, teams, orgRoles] = await Promise.all([
        audience.groups.length
            ? prisma.group.findMany({
                  where: { id: { in: audience.groups } },
                  select: { id: true, name: true }
              })
            : [],
        audience.roles.length
            ? prisma.role.findMany({
                  where: { id: { in: audience.roles } },
                  select: { id: true, name: true }
              })
            : [],
        audience.teams.length
            ? prisma.team.findMany({
                  where: { id: { in: audience.teams }, ...(orgId ? { orgId } : {}) },
                  select: { id: true, name: true }
              })
            : [],
        audience.orgRoles.length && orgId
            ? prisma.orgRole.findMany({
                  where: { orgId, slug: { in: audience.orgRoles } },
                  select: { slug: true, name: true }
              })
            : []
    ]);
    return Object.fromEntries([
        ...groups.map((row) => [row.id, row.name] as const),
        ...roles.map((row) => [row.id, row.name] as const),
        ...teams.map((row) => [row.id, row.name] as const),
        ...orgRoles.map((row) => [row.slug, row.name] as const)
    ]);
}

/**
 * Null when every id in the audience belongs to this owner and the owner may
 * restrict its keys at all; otherwise the list that does not. Checked on every
 * write, so a forged id from another organization never lands on a key.
 */
export async function audienceRefusal(
    owner: KeyOwner,
    audience: KeyAudience
): Promise<keyof KeyAudience | "owner" | null> {
    if (typeof owner === "string") {
        const restricted =
            audience.groups.length +
            audience.roles.length +
            audience.teams.length +
            audience.orgRoles.length;
        return restricted > 0 ? "owner" : null;
    }
    if (isOrgOwner(owner)) {
        if (audience.groups.length > 0) return "groups";
        if (audience.roles.length > 0) return "roles";
        const [teams, roles] = await Promise.all([
            audience.teams.length
                ? prisma.team.count({ where: { orgId: owner.orgId, id: { in: audience.teams } } })
                : 0,
            audience.orgRoles.length
                ? prisma.orgRole.count({
                      where: { orgId: owner.orgId, slug: { in: audience.orgRoles } }
                  })
                : 0
        ]);
        if (teams !== new Set(audience.teams).size) return "teams";
        if (roles !== new Set(audience.orgRoles).size) return "orgRoles";
        return null;
    }
    if (audience.orgRoles.length > 0) return "orgRoles";
    const [groups, roles, teams] = await Promise.all([
        audience.groups.length ? prisma.group.count({ where: { id: { in: audience.groups } } }) : 0,
        audience.roles.length ? prisma.role.count({ where: { id: { in: audience.roles } } }) : 0,
        audience.teams.length ? prisma.team.count({ where: { id: { in: audience.teams } } }) : 0
    ]);
    if (groups !== new Set(audience.groups).size) return "groups";
    if (roles !== new Set(audience.roles).size) return "roles";
    if (teams !== new Set(audience.teams).size) return "teams";
    return null;
}

/**
 * What one person reads a shared owner's rows through: keeps the ones whose
 * audience admits them (`key-audience.ts`). Their memberships are read once,
 * and for the deployment's rows only when one is restricted at all, so a
 * deployment that never set an audience reads exactly what it read before.
 * `userId` null is the deployment asking about its own keys, which no
 * audience narrows.
 */
export function audienceReader(userId: string | null) {
    let member: Promise<Membership> | null = null;
    return async <T extends { audience?: string }>(
        rows: T[],
        orgId: string | null
    ): Promise<T[]> => {
        if (userId === null || rows.length === 0) return rows;
        // An organization's keys are always checked: even one open to everyone
        // is not for a restricted or suspended member of it.
        if (orgId === null && rows.every((row) => !row.audience)) return rows;
        member ??= membershipOf(userId);
        const read = await member;
        return rows.filter((row) => audienceAdmits(row.audience, read, orgId));
    };
}
