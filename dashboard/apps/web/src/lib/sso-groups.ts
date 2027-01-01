/**
 * Access that follows the groups somebody is in at their identity provider.
 *
 * Applied at every sign-in through the provider: what a matching rule gives is
 * added, and what a rule gave before and none gives now is taken away. Only what a
 * rule gave is ever taken away, or has its role changed: somebody added to an
 * organization by hand stays there with the role they were given, an owner is
 * never touched, and a suspended member stays suspended.
 */

import "server-only";

import { z } from "zod";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import * as orgs from "@/lib/orgs/org-service";
import { markPrincipalsMoved } from "@polaris/auth";
import { recordAudit } from "@/lib/audit-service";
import { assertRoom } from "@/lib/orgs/invitation-service";
import { ensureSystemRoles, roleIsRestricted } from "@/lib/orgs/role-service";

/** The groups kept from the last sign-in, for the screen to offer. */
const KEPT_GROUPS = 100;

const lastGroupsSchema = z.object({ at: z.string(), groups: z.array(z.string()) });

/** One rule as it is stored. */
export interface StoredRule {
    readonly group: string;
    readonly orgId: string | null;
    readonly orgRole: string | null;
    readonly teamId: string | null;
    readonly roleId: string | null;
}

/** What a set of groups gives: a role and teams per organization, and roles in Polaris. */
export interface WantedAccess {
    readonly orgs: ReadonlyMap<string, { readonly role: string; readonly teams: ReadonlySet<string> }>;
    readonly roles: ReadonlySet<string>;
}

/** What the rules give somebody in these groups. The first rule that names an
 *  organization decides the role there; every one of them adds its team. */
export function accessFor(rules: readonly StoredRule[], groups: readonly string[]): WantedAccess {
    const orgAccess = new Map<string, { role: string; teams: Set<string> }>();
    const roles = new Set<string>();
    for (const rule of rules) {
        if (!groups.some((group) => core.sameSsoGroup(group, rule.group))) continue;
        if (rule.roleId) roles.add(rule.roleId);
        if (!rule.orgId || !rule.orgRole) continue;
        const access = orgAccess.get(rule.orgId) ?? { role: rule.orgRole, teams: new Set<string>() };
        if (rule.teamId) access.teams.add(rule.teamId);
        orgAccess.set(rule.orgId, access);
    }
    return { orgs: orgAccess, roles };
}

/**
 * Bring one person's access in line with the groups they signed in with. Never
 * throws: an organization that is full, or one that failed, must not keep them out
 * of the rest or out of Polaris.
 */
export async function applySsoGroups(input: {
    userId: string;
    providerId: string;
    groups: readonly string[];
}): Promise<void> {
    const { userId, providerId } = input;
    try {
        const [rules, held] = await Promise.all([
            prisma.ssoGroupRule.findMany({
                where: { providerId },
                orderBy: { position: "asc" },
                select: { group: true, orgId: true, orgRole: true, teamId: true, roleId: true }
            }),
            prisma.ssoGrant.findMany({
                where: { providerId, userId },
                select: {
                    memberId: true,
                    teamId: true,
                    roleId: true,
                    member: { select: { orgId: true } }
                }
            }),
            prisma.ssoProvider.updateMany({
                where: { providerId },
                data: {
                    lastGroups: JSON.stringify({
                        at: new Date().toISOString(),
                        groups: input.groups.slice(0, KEPT_GROUPS)
                    })
                }
            })
        ]);
        if (rules.length === 0 && held.length === 0) return;
        const wanted = accessFor(rules, input.groups);
        const changes: string[] = [];
        const step = async (label: string, run: () => Promise<boolean>): Promise<void> => {
            try {
                if (await run()) changes.push(label);
            } catch (error) {
                console.error(`[sso] ${label} failed for ${userId}`, error);
            }
        };
        // Taken away before anything is given, so somebody moving from one
        // organization to another never holds both.
        for (const grant of held) {
            const orgId = grant.member?.orgId;
            if (orgId && !wanted.orgs.has(orgId))
                await step(`leave ${orgId}`, () => leave(orgId, userId));
            const teamId = grant.teamId;
            if (teamId && ![...wanted.orgs.values()].some((org) => org.teams.has(teamId))) {
                await step(`leave team ${teamId}`, async () => {
                    await orgs.removeTeamMember(teamId, userId);
                    return true;
                });
            }
            const roleId = grant.roleId;
            if (roleId && !wanted.roles.has(roleId)) {
                await step(`lose role ${roleId}`, async () => {
                    await prisma.userRole.deleteMany({ where: { userId, roleId } });
                    return true;
                });
            }
        }
        for (const [orgId, access] of wanted.orgs) {
            await step(`join ${orgId}`, () => join({ userId, providerId, orgId, role: access.role }));
            for (const teamId of access.teams)
                await step(`join team ${teamId}`, () => joinTeam({ userId, providerId, orgId, teamId }));
        }
        for (const roleId of wanted.roles)
            await step(`role ${roleId}`, () => giveRole({ userId, providerId, roleId }));
        if (changes.length === 0) return;
        await markPrincipalsMoved([userId]);
        await recordAudit({
            actorId: userId,
            action: "instance.sso.groups",
            targetType: "user",
            targetId: userId,
            metadata: { providerId, changes }
        });
    } catch (error) {
        console.error(`[sso] the groups of ${userId} could not be applied`, error);
    }
}

async function leave(orgId: string, userId: string): Promise<boolean> {
    const member = await prisma.organizationMember.findUnique({
        where: { orgId_userId: { orgId, userId } },
        select: { suspendedAt: true, org: { select: { ownerId: true } } }
    });
    // Taking a suspended member off the roster would lift the suspension the day
    // they are back in the group.
    if (!member || member.suspendedAt || member.org.ownerId === userId) return false;
    await orgs.removeOrgMember(orgId, userId);
    return true;
}

/** Put somebody in an organization, or on the role a rule gives them there. */
async function join(input: {
    userId: string;
    providerId: string;
    orgId: string;
    role: string;
}): Promise<boolean> {
    const { userId, providerId, orgId, role } = input;
    const [org, member] = await Promise.all([
        prisma.organization.findUnique({ where: { id: orgId }, select: { ownerId: true } }),
        prisma.organizationMember.findUnique({
            where: { orgId_userId: { orgId, userId } },
            select: {
                role: true,
                suspendedAt: true,
                suspendedRole: true,
                ssoGrant: { select: { id: true } }
            }
        })
    ]);
    if (!org || org.ownerId === userId) return false;
    if (member) {
        if (!member.ssoGrant) return false;
        const current = member.suspendedAt ? (member.suspendedRole ?? member.role) : member.role;
        if (current === role) return false;
        // Refuses a role the organization no longer has, which leaves them as they are.
        await orgs.setOrgMemberRole(orgId, userId, role);
        return true;
    }
    await ensureSystemRoles(orgId);
    if (!(await prisma.orgRole.findUnique({
        where: { orgId_slug: { orgId, slug: role } },
        select: { id: true }
    }))) {
        throw new Error(`the organization has no role "${role}"`);
    }
    await assertRoom(orgId, userId);
    await prisma.organizationMember.create({
        data: {
            orgId,
            userId,
            role,
            restricted: await roleIsRestricted(orgId, role),
            ssoGrant: { create: { providerId, userId } }
        }
    });
    return true;
}

async function joinTeam(input: {
    userId: string;
    providerId: string;
    orgId: string;
    teamId: string;
}): Promise<boolean> {
    const { userId, providerId, orgId, teamId } = input;
    const [team, member, already] = await Promise.all([
        prisma.team.findFirst({ where: { id: teamId, orgId }, select: { id: true } }),
        prisma.organizationMember.findUnique({
            where: { orgId_userId: { orgId, userId } },
            select: { suspendedAt: true, org: { select: { ownerId: true } } }
        }),
        prisma.teamMember.findUnique({
            where: { teamId_userId: { teamId, userId } },
            select: { teamId: true }
        })
    ]);
    // A team never holds somebody the organization does not, and a suspended
    // member is on none until restored.
    if (!team || !member || member.suspendedAt || already) return false;
    await prisma.$transaction([
        prisma.teamMember.create({ data: { teamId, userId } }),
        prisma.ssoGrant.create({ data: { providerId, userId, teamId } })
    ]);
    return true;
}

async function giveRole(input: {
    userId: string;
    providerId: string;
    roleId: string;
}): Promise<boolean> {
    const { userId, providerId, roleId } = input;
    const already = await prisma.userRole.findUnique({
        where: { userId_roleId: { userId, roleId } },
        select: { roleId: true }
    });
    if (already) return false;
    await prisma.$transaction([
        prisma.userRole.create({ data: { userId, roleId } }),
        prisma.ssoGrant.create({ data: { providerId, userId, roleId } })
    ]);
    return true;
}

// ---------------------------------------------------------------------------
// The administrator's screen
// ---------------------------------------------------------------------------

/** One rule with the names its ids stand for. */
export interface SsoGroupRuleView {
    readonly rule: core.SsoGroupRule;
    readonly orgName: string | null;
}

export interface SsoGroupsView {
    readonly rules: SsoGroupRuleView[];
    /** The groups the last sign-in carried, or null when nobody signed in yet. */
    readonly last: { readonly at: string; readonly groups: string[] } | null;
    /** The roles of Polaris itself. */
    readonly roles: { readonly id: string; readonly name: string }[];
}

export async function ssoGroups(providerId: string): Promise<SsoGroupsView | null> {
    const [provider, roles] = await Promise.all([
        prisma.ssoProvider.findUnique({
            where: { providerId },
            select: {
                lastGroups: true,
                groupRules: {
                    orderBy: { position: "asc" },
                    take: core.SSO_MAX_GROUP_RULES,
                    select: {
                        group: true,
                        orgId: true,
                        orgRole: true,
                        teamId: true,
                        roleId: true,
                        org: { select: { name: true } }
                    }
                }
            }
        }),
        prisma.role.findMany({ orderBy: { name: "asc" }, take: 500, select: { id: true, name: true } })
    ]);
    if (!provider) return null;
    return {
        rules: provider.groupRules.flatMap((row): SsoGroupRuleView[] =>
            row.roleId
                ? [{ rule: { kind: "polaris", group: row.group, roleId: row.roleId }, orgName: null }]
                : row.orgId && row.orgRole
                  ? [
                        {
                            rule: {
                                kind: "org",
                                group: row.group,
                                orgId: row.orgId,
                                role: row.orgRole,
                                teamId: row.teamId
                            },
                            orgName: row.org?.name ?? null
                        }
                    ]
                  : []
        ),
        last: parseLast(provider.lastGroups),
        roles
    };
}

function parseLast(raw: string | null): SsoGroupsView["last"] {
    if (!raw) return null;
    try {
        const parsed = lastGroupsSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** A rule names something that is not there: an organization, one of its roles or
 *  teams, or a role. `index` is the rule's. */
export class SsoRuleError extends Error {
    constructor(readonly index: number) {
        super(`rule ${index} names something that does not exist`);
    }
}

/** Replace a provider's rules. They apply to each person the next time they sign in. */
export async function saveSsoGroupRules(
    providerId: string,
    rules: readonly core.SsoGroupRule[]
): Promise<void> {
    const orgIds = [...new Set(rules.flatMap((rule) => (rule.kind === "org" ? [rule.orgId] : [])))];
    for (const orgId of orgIds) await ensureSystemRoles(orgId).catch(() => undefined);
    const [orgRoles, teams, roles] = await Promise.all([
        prisma.orgRole.findMany({
            where: { orgId: { in: orgIds } },
            select: { orgId: true, slug: true }
        }),
        prisma.team.findMany({
            where: {
                id: {
                    in: rules.flatMap((rule) =>
                        rule.kind === "org" && rule.teamId ? [rule.teamId] : []
                    )
                }
            },
            select: { id: true, orgId: true }
        }),
        prisma.role.findMany({
            where: {
                id: { in: rules.flatMap((rule) => (rule.kind === "polaris" ? [rule.roleId] : [])) }
            },
            select: { id: true }
        })
    ]);
    rules.forEach((rule, index) => {
        const known =
            rule.kind === "polaris"
                ? roles.some((role) => role.id === rule.roleId)
                : orgRoles.some((role) => role.orgId === rule.orgId && role.slug === rule.role) &&
                  (rule.teamId === null ||
                      teams.some((team) => team.id === rule.teamId && team.orgId === rule.orgId));
        if (!known) throw new SsoRuleError(index);
    });
    await prisma.$transaction([
        prisma.ssoGroupRule.deleteMany({ where: { providerId } }),
        prisma.ssoGroupRule.createMany({
            data: rules.map((rule, position) =>
                rule.kind === "polaris"
                    ? { providerId, position, group: rule.group, roleId: rule.roleId }
                    : {
                          providerId,
                          position,
                          group: rule.group,
                          orgId: rule.orgId,
                          orgRole: rule.role,
                          teamId: rule.teamId
                      }
            )
        })
    ]);
}

const ORG_PAGE = 30;

/** Organizations by name, a page at a time, for the rule's picker. */
export async function searchSsoOrgs(
    query: string,
    cursor: string | null
): Promise<{ items: { id: string; name: string; slug: string }[]; next: string | null }> {
    const rows = await prisma.organization.findMany({
        where: query
            ? {
                  OR: [
                      { name: { contains: query, mode: "insensitive" } },
                      { slug: { contains: query, mode: "insensitive" } }
                  ]
              }
            : {},
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take: ORG_PAGE + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: { id: true, name: true, slug: true }
    });
    const items = rows.slice(0, ORG_PAGE);
    return { items, next: rows.length > ORG_PAGE ? (items.at(-1)?.id ?? null) : null };
}

/** One organization's roles and teams, for the rest of the rule. */
export async function ssoOrgOptions(orgId: string): Promise<{
    roles: { slug: string; name: string }[];
    teams: { id: string; name: string }[];
}> {
    await ensureSystemRoles(orgId);
    const [roles, teams] = await Promise.all([
        prisma.orgRole.findMany({
            where: { orgId },
            orderBy: { name: "asc" },
            take: 500,
            select: { slug: true, name: true }
        }),
        prisma.team.findMany({
            where: { orgId },
            orderBy: { name: "asc" },
            take: 2000,
            select: { id: true, name: true }
        })
    ]);
    return { roles, teams };
}
