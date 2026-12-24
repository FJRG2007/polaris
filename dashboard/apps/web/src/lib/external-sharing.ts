/**
 * The organization's external sharing level, and the one check every share action
 * and every access decision asks of it.
 *
 * The level is read live and never copied: a share carries no record of the level
 * it was made under, so tightening the level stops what it no longer allows on the
 * next request and loosening it brings the same rows back. Nothing is swept and
 * nothing is rewritten, which is what makes "blocked by the setting" a state the
 * screens can show instead of a deletion nobody can undo.
 *
 * What the level governs is what an ORGANIZATION owns - its Drive today, and each
 * other app's org-owned things as they ask the same check. A personal drive
 * belongs to a person, not to an organization they happen to be on, so no
 * organization's level reaches it.
 */

import { prisma } from "@polaris/db";
import {
    audienceOfLink,
    audienceOfStanding,
    isOutsideAudience,
    readExternalSharingLevel,
    sharingLevelAllows,
    type ExternalSharingLevel,
    type SharingAudience,
    type SharingStanding
} from "@polaris/core";

/** Raised when the organization's level does not let this kind of share through. */
export class SharingBlockedError extends Error {
    public readonly level: ExternalSharingLevel;
    public readonly audience: SharingAudience;
    public constructor(level: ExternalSharingLevel, audience: SharingAudience) {
        super("This organization does not allow sharing this way");
        this.name = "SharingBlockedError";
        this.level = level;
        this.audience = audience;
    }
}

/** Who a grant may name. */
export interface SharePrincipal {
    readonly type: "user" | "group" | "org";
    readonly id: string;
}

/** The organization governing a share and the level it sets. */
export interface SharingGovernor {
    readonly orgId: string;
    readonly level: ExternalSharingLevel;
}

/** An organization's level. One that is gone or unreadable is the open default. */
export async function orgSharingLevel(orgId: string): Promise<ExternalSharingLevel> {
    const org = await prisma.organization.findUnique({
        where: { id: orgId },
        select: { externalSharing: true }
    });
    return readExternalSharingLevel(org?.externalSharing);
}

/** Store the level. The caller has already checked the actor may. */
export async function writeOrgSharingLevel(
    orgId: string,
    level: ExternalSharingLevel
): Promise<{ previous: ExternalSharingLevel }> {
    const previous = await orgSharingLevel(orgId);
    if (previous !== level) {
        await prisma.organization.update({
            where: { id: orgId },
            data: { externalSharing: level }
        });
    }
    return { previous };
}

/**
 * Who each of these accounts is, measured from one organization.
 *
 * The roster as the access checks read it: the owner and anybody not on the guest
 * role are members; the guest role is a guest; a suspended member holds nothing
 * and is outside, as is everybody the roster does not name.
 */
export async function standingsIn(
    orgId: string,
    userIds: readonly string[]
): Promise<Map<string, SharingStanding>> {
    const unique = [...new Set(userIds)];
    if (unique.length === 0) return new Map();
    const org = await prisma.organization.findUnique({
        where: { id: orgId },
        select: {
            ownerId: true,
            members: {
                where: { userId: { in: unique } },
                select: { userId: true, restricted: true, suspendedAt: true }
            }
        }
    });
    return readStandings(org, unique);
}

/** The standings a roster read gives these accounts; nobody is on the roster of
 *  an organization that is gone. */
function readStandings(
    org: {
        ownerId: string;
        members: readonly { userId: string; restricted: boolean; suspendedAt: Date | null }[];
    } | null,
    userIds: readonly string[]
): Map<string, SharingStanding> {
    const out = new Map<string, SharingStanding>(userIds.map((id) => [id, "outside"]));
    if (!org) return out;
    for (const member of org.members) {
        if (member.suspendedAt) continue;
        out.set(member.userId, member.restricted ? "guest" : "member");
    }
    if (out.has(org.ownerId)) out.set(org.ownerId, "member");
    return out;
}

/** One account's standing in one organization. */
export async function standingIn(orgId: string, userId: string): Promise<SharingStanding> {
    return (await standingsIn(orgId, [userId])).get(userId) ?? "outside";
}

/**
 * The organizations whose roster this account is fully on: owned, or a member that
 * is neither a guest nor suspended. What a grant to a whole organization reaches
 * them through, so a guest or a suspended member of the recipient gets nothing.
 */
export async function rosterOrgIds(userId: string): Promise<string[]> {
    const [owned, member] = await Promise.all([
        prisma.organization.findMany({ where: { ownerId: userId }, select: { id: true } }),
        prisma.organizationMember.findMany({
            where: { userId, restricted: false, suspendedAt: null },
            select: { orgId: true }
        })
    ]);
    return [...new Set([...owned.map((org) => org.id), ...member.map((row) => row.orgId)])];
}

/**
 * The organization that owns a Drive connection and the level it sets, or null
 * when nothing governs it: a personal drive, a NAS somebody connected, a source
 * that has no row.
 */
export async function connectionGovernor(connectionId: string): Promise<SharingGovernor | null> {
    const row = await prisma.storageConnection.findUnique({
        where: { id: connectionId },
        select: { orgId: true, org: { select: { externalSharing: true } } }
    });
    if (!row?.orgId) return null;
    return { orgId: row.orgId, level: readExternalSharingLevel(row.org?.externalSharing) };
}

/** `connectionGovernor` for many connections in one query; one nothing governs is
 *  left out of the map. */
export async function connectionGovernors(
    connectionIds: readonly string[]
): Promise<Map<string, SharingGovernor>> {
    const governors = new Map<string, SharingGovernor>();
    if (connectionIds.length === 0) return governors;
    const rows = await prisma.storageConnection.findMany({
        where: { id: { in: [...new Set(connectionIds)] }, orgId: { not: null } },
        select: { id: true, orgId: true, org: { select: { externalSharing: true } } }
    });
    for (const row of rows) {
        if (!row.orgId) continue;
        const level = readExternalSharingLevel(row.org?.externalSharing);
        governors.set(row.id, { orgId: row.orgId, level });
    }
    return governors;
}

/**
 * Refuse a share to this kind of recipient when the organization that owns the
 * connection does not allow it. The one call every grant, invitation and link
 * writes through; a connection nothing governs always passes.
 */
export async function assertShareAllowed(
    connectionId: string,
    audience: SharingAudience
): Promise<void> {
    const governor = await connectionGovernor(connectionId);
    if (governor && !sharingLevelAllows(governor.level, audience)) {
        throw new SharingBlockedError(governor.level, audience);
    }
}

/**
 * The furthest-out audience each of these groups reaches, measured from one
 * organization: an account once anybody in it is off the roster, else a guest
 * once anybody is one. A group of members only, or of nobody, is left out.
 */
async function groupAudiences(
    orgId: string,
    groupIds: readonly string[]
): Promise<Map<string, SharingAudience>> {
    if (groupIds.length === 0) return new Map();
    const id = { in: [...new Set(groupIds)] };
    const ownedOrgs = { none: { id: orgId } };
    const [outside, guests] = await Promise.all([
        prisma.group.findMany({
            where: {
                id,
                members: {
                    some: {
                        user: { ownedOrgs, orgMemberships: { none: { orgId, suspendedAt: null } } }
                    }
                }
            },
            select: { id: true }
        }),
        prisma.group.findMany({
            where: {
                id,
                members: {
                    some: {
                        user: {
                            ownedOrgs,
                            orgMemberships: { some: { orgId, suspendedAt: null, restricted: true } }
                        }
                    }
                }
            },
            select: { id: true }
        })
    ]);
    return new Map<string, SharingAudience>([
        ...guests.map((group) => [group.id, "guest"] as const),
        ...outside.map((group) => [group.id, "account"] as const)
    ]);
}

/**
 * Who each share reaches, as the audiences its owning organization sees, in the
 * order given. Each organization's roster and groups are asked once, whatever the
 * list holds. A group counts as the furthest-out person in it: one outsider is
 * what refuses it. Another organization is always an account.
 */
async function audiencesOf(
    shares: readonly { orgId: string; principal: SharePrincipal }[]
): Promise<SharingAudience[][]> {
    const asked = new Map<string, { user: string[]; group: string[] }>();
    for (const { orgId, principal } of shares) {
        const ids = asked.get(orgId) ?? { user: [], group: [] };
        asked.set(orgId, ids);
        if (principal.type !== "org") ids[principal.type].push(principal.id);
    }
    const reads = new Map(
        await Promise.all(
            [...asked].map(async ([orgId, ids]) => {
                const [people, groups] = await Promise.all([
                    standingsIn(orgId, ids.user),
                    groupAudiences(orgId, ids.group)
                ]);
                return [orgId, { people, groups }] as const;
            })
        )
    );
    return shares.map(({ orgId, principal }) => {
        if (principal.type === "org") return [principal.id === orgId ? "member" : "account"];
        const read = reads.get(orgId);
        if (principal.type === "user") {
            return [audienceOfStanding(read?.people.get(principal.id) ?? "outside")];
        }
        const furthest = read?.groups.get(principal.id);
        return furthest ? [furthest] : [];
    });
}

/**
 * Whether a grant naming this principal is let through, by who it names.
 *
 *  - a person: their standing in the owning organization;
 *  - a group: every one of its people must be let through (an empty group reaches
 *    nobody and is let through);
 *  - another organization: always outside, so as an account.
 *
 * Returns null when the share is fine and the audience that is refused when not.
 */
export async function blockedAudience(
    governor: SharingGovernor | null,
    principal: SharePrincipal
): Promise<SharingAudience | null> {
    return (await blockedAudiences([{ governor, principal }]))[0] ?? null;
}

/**
 * `blockedAudience` for a whole list, in the order it was given. Nothing is read
 * for a share no organization governs, or whose level lets every account through.
 */
export async function blockedAudiences(
    shares: readonly { governor: SharingGovernor | null; principal: SharePrincipal }[]
): Promise<(SharingAudience | null)[]> {
    const strict = shares.flatMap(({ governor, principal }, index) =>
        governor && !sharingLevelAllows(governor.level, "account")
            ? [{ index, orgId: governor.orgId, level: governor.level, principal }]
            : []
    );
    const blocked = new Array<SharingAudience | null>(shares.length).fill(null);
    const audiences = await audiencesOf(strict);
    strict.forEach(({ index, level }, at) => {
        blocked[index] = refusedOf(level, audiences[at] ?? []);
    });
    return blocked;
}

/** The first audience a level refuses, or null when it lets every one through. */
function refusedOf(
    level: ExternalSharingLevel,
    audiences: readonly SharingAudience[]
): SharingAudience | null {
    return audiences.find((audience) => !sharingLevelAllows(level, audience)) ?? null;
}

/**
 * What a share dialog has to know about each person or group before they are
 * picked: whether sharing with them leaves the organization, and the audience its
 * level refuses them as, if it does.
 */
export async function judgeRecipients(
    governor: SharingGovernor,
    principals: readonly SharePrincipal[]
): Promise<{ outside: boolean; blocked: SharingAudience | null }[]> {
    const audiences = await audiencesOf(
        principals.map((principal) => ({ orgId: governor.orgId, principal }))
    );
    return audiences.map((reached) => ({
        outside: reached.some(isOutsideAudience),
        blocked: refusedOf(governor.level, reached)
    }));
}

/** Throws the first refusal among these recipients, if the governor has one. */
async function assertAllAllowed(
    governor: SharingGovernor | null,
    principals: readonly SharePrincipal[]
): Promise<void> {
    if (!governor) return;
    const blocked = await blockedAudiences(
        principals.map((principal) => ({ governor, principal }))
    );
    const refused = blocked.find((audience) => audience !== null);
    if (refused) throw new SharingBlockedError(governor.level, refused);
}

/** Throws when any of these recipients is refused by the level of the
 *  organization that owns the connection. */
export async function assertPrincipalsAllowed(
    connectionId: string,
    principals: readonly SharePrincipal[]
): Promise<void> {
    await assertAllAllowed(await connectionGovernor(connectionId), principals);
}

/** `assertPrincipalsAllowed` for the one principal a grant names. */
export async function assertPrincipalAllowed(
    connectionId: string,
    principal: SharePrincipal
): Promise<void> {
    await assertPrincipalsAllowed(connectionId, [principal]);
}

/**
 * Whether a link of this shape is let through: it asks for an account when it
 * has a rule naming who may open it or an invite list.
 */
export function linkAudienceOf(link: {
    requireLogin?: boolean | null;
    allowedUsers?: string | null;
    kind?: string | null;
}): SharingAudience {
    let named = false;
    try {
        const parsed: unknown = JSON.parse(link.allowedUsers || "[]");
        named = Array.isArray(parsed) && parsed.length > 0;
    } catch {
        named = false;
    }
    return audienceOfLink(link.requireLogin === true || named || link.kind === "invite");
}

/** Refuse a link on this connection that the owning organization's level forbids. */
export async function assertLinkAllowed(
    connectionId: string,
    link: Parameters<typeof linkAudienceOf>[0]
): Promise<void> {
    await assertShareAllowed(connectionId, linkAudienceOf(link));
}

/**
 * Whether a link that already exists may still be opened. Asked on every open, so
 * a link made while the level was open stops the moment the level tightens and
 * works again if it is loosened.
 */
export async function linkStillAllowed(
    connectionOrgId: string | null | undefined,
    link: Parameters<typeof linkAudienceOf>[0]
): Promise<boolean> {
    if (!connectionOrgId) return true;
    return sharingLevelAllows(await orgSharingLevel(connectionOrgId), linkAudienceOf(link));
}

/**
 * Whether a requester reaches an organization's Drive through a grant at this
 * level. Members always do; the rest by their standing.
 */
export async function requesterAllowed(
    orgId: string,
    level: ExternalSharingLevel,
    userId: string
): Promise<boolean> {
    if (level === "anyone") return true;
    return sharingLevelAllows(level, audienceOfStanding(await standingIn(orgId, userId)));
}

/** The key `requestersShutOut` files a pair under. */
export function shutOutKey(orgId: string, userId: string): string {
    return `${orgId}:${userId}`;
}

/**
 * Which of these accounts each of these organizations' levels shuts out of what
 * they were granted there, as `shutOutKey` pairs. One query however many of
 * either there are.
 */
export async function requestersShutOut(
    orgIds: readonly string[],
    userIds: readonly string[]
): Promise<Set<string>> {
    const shut = new Set<string>();
    if (orgIds.length === 0 || userIds.length === 0) return shut;
    const people = [...new Set(userIds)];
    const orgs = await prisma.organization.findMany({
        where: { id: { in: [...new Set(orgIds)] } },
        select: {
            id: true,
            externalSharing: true,
            ownerId: true,
            members: {
                where: { userId: { in: people } },
                select: { userId: true, restricted: true, suspendedAt: true }
            }
        }
    });
    for (const org of orgs) {
        const level = readExternalSharingLevel(org.externalSharing);
        if (level === "anyone") continue;
        for (const [userId, standing] of readStandings(org, people)) {
            if (!sharingLevelAllows(level, audienceOfStanding(standing))) {
                shut.add(shutOutKey(org.id, userId));
            }
        }
    }
    return shut;
}

/**
 * Which of these organizations' levels shut this requester out of what they were
 * granted there. For the lists that must not offer what the check would refuse.
 */
export async function orgsBlockingRequester(
    userId: string,
    orgIds: readonly string[]
): Promise<Set<string>> {
    const shut = await requestersShutOut(orgIds, [userId]);
    return new Set(orgIds.filter((orgId) => shut.has(shutOutKey(orgId, userId))));
}

// ---------------------------------------------------------------------------
// The same check, for things an organization owns that are not a Drive
// ---------------------------------------------------------------------------

/** The level an organization sets, as the governor the checks above take; null
 *  when the thing has no owning organization and so nothing governs it. */
export async function orgGovernor(
    orgId: string | null | undefined
): Promise<SharingGovernor | null> {
    return orgId ? { orgId, level: await orgSharingLevel(orgId) } : null;
}

/** Refuse a list of grants on something the owning organization owns, when its
 *  level does not let one of the recipients through. The level and the roster are
 *  read once for the whole list. */
export async function assertOrgPrincipalsAllowed(
    orgId: string | null | undefined,
    principals: readonly SharePrincipal[]
): Promise<void> {
    if (principals.length === 0) return;
    await assertAllAllowed(await orgGovernor(orgId), principals);
}

/** Refuse a link on something the owning organization owns, when its level does
 *  not let a link of this shape through. */
export async function assertOrgLinkAllowed(
    orgId: string | null | undefined,
    link: Parameters<typeof linkAudienceOf>[0]
): Promise<void> {
    const governor = await orgGovernor(orgId);
    const audience = linkAudienceOf(link);
    if (governor && !sharingLevelAllows(governor.level, audience)) {
        throw new SharingBlockedError(governor.level, audience);
    }
}
