/**
 * An organization's things, reached one at a time.
 *
 * Two ways in, and one check that answers for both, so the screen that draws a
 * button and the action behind it cannot disagree:
 *
 * - **By role.** The organization's role says what its members may do with every
 *   thing of a kind ("open the organization's remote computers"). Owners and
 *   admins hold the wildcard and keep reaching everything.
 * - **By grant.** One thing handed to one person (or a team or role of the
 *   organization) through its share dialog: an `AccessGrant` naming the subject's
 *   type, its id and a capability. A grant to a person counts whether or not they
 *   are on the roster - that is how somebody reaches one machine without being
 *   invited to the organization - and those people are the organization's
 *   outside collaborators, listed on its People page.
 *
 * Which org permissions reach which capability is the subject's own word, passed
 * in by the app that owns it. Server-only.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { liveGrants } from "@/lib/access/grants";
import { resolveOrgAccess } from "@/lib/orgs/org-service";

export interface OrgResourceActor {
    readonly id: string;
    readonly isAdmin: boolean;
}

/** How somebody reaches one thing, or why they do not. */
export interface OrgResourceVerdict {
    readonly allowed: boolean;
    /** `role`: their role in the owning organization; `grant`: a share of this
     *  one thing; null when refused. */
    readonly via: "role" | "grant" | null;
    /** Whether they are on the owning organization's roster (always true for
     *  something no organization owns). */
    readonly member: boolean;
}

/**
 * Whether `actor` may do `capability` with one thing.
 *
 * `orgId` is the organization that owns it, null for somebody's own. `roleReaches`
 * lists the org permissions that grant the capability across every thing of this
 * kind; any one is enough. A grant counts when it is live and at least as strong
 * as the capability on the subject's own ladder. A non-member is held to grants
 * addressed to them by name: a team or a role is the organization's, and leaving
 * it is leaving those.
 */
export async function orgResourceAccess(
    actor: OrgResourceActor,
    subject: core.GrantSubject,
    subjectId: string,
    orgId: string | null,
    capability: string,
    roleReaches: readonly string[]
): Promise<OrgResourceVerdict> {
    const access = orgId ? await resolveOrgAccess(actor, orgId) : null;
    const member = orgId === null || access !== null;
    if (
        access &&
        roleReaches.some((permission) => core.hasOrgPermission(access.permissions, permission))
    ) {
        return { allowed: true, via: "role", member };
    }
    const held = (await liveGrants(actor.id, subject, subjectId)).filter((grant) =>
        core.atLeast(subject, grant.capability, capability)
    );
    if (held.length === 0) return { allowed: false, via: null, member };
    // What a share gave somebody who is not a full member of the owning
    // organization stops working while its external sharing level shuts them out,
    // and comes back when it is loosened: the rows are never touched. The grants
    // above were judged against the organization stamped on each of them; this is
    // the one that owns the thing now.
    if (orgId) {
        const { orgSharingLevel, requesterAllowed } = await import("@/lib/external-sharing");
        if (!(await requesterAllowed(orgId, await orgSharingLevel(orgId), actor.id))) {
            return { allowed: false, via: null, member };
        }
    }
    if (member) return { allowed: true, via: "grant", member };
    const direct = await prisma.accessGrant.count({
        where: {
            id: { in: held.map((grant) => grant.id) },
            principalType: "user",
            principalId: actor.id
        }
    });
    return direct > 0
        ? { allowed: true, via: "grant", member }
        : { allowed: false, via: null, member };
}

/**
 * Which of `subjectIds` this person holds by a live grant addressed to them by
 * name, owned by an organization they are not on: the things an outside
 * collaborator reaches. One query for the grants, one for the rosters.
 */
export async function outsideGrantedIds(
    userId: string,
    subject: core.GrantSubject,
    subjectIds: readonly string[]
): Promise<string[]> {
    if (subjectIds.length === 0) return [];
    const rows = await prisma.accessGrant.findMany({
        where: {
            subjectType: subject,
            subjectId: { in: [...subjectIds] },
            principalType: "user",
            principalId: userId,
            orgId: { not: null }
        },
        select: { subjectId: true, orgId: true }
    });
    const orgIds = [...new Set(rows.flatMap((row) => (row.orgId ? [row.orgId] : [])))];
    if (orgIds.length === 0) return [];
    const [memberships, owned] = await Promise.all([
        prisma.organizationMember.findMany({
            where: { userId, orgId: { in: orgIds } },
            select: { orgId: true }
        }),
        prisma.organization.findMany({
            where: { ownerId: userId, id: { in: orgIds } },
            select: { id: true }
        })
    ]);
    const on = new Set([...memberships.map((row) => row.orgId), ...owned.map((row) => row.id)]);
    return [
        ...new Set(
            rows.filter((row) => row.orgId && !on.has(row.orgId)).map((row) => row.subjectId)
        )
    ];
}

/** One thing an outside collaborator was given. */
export interface OutsideGrantView {
    readonly grantId: string;
    readonly subject: string;
    readonly subjectId: string;
    /** The thing's own name, when its kind has one this page can read. */
    readonly name: string | null;
    readonly capability: string;
    readonly createdAt: Date;
}

/** A person holding grants on the organization's things without being on its roster. */
export interface OutsideCollaboratorView {
    readonly userId: string;
    readonly name: string;
    readonly username: string | null;
    readonly image: string | null;
    readonly grants: OutsideGrantView[];
}

/** The most grants one page of outside collaborators is drawn from. */
export const OUTSIDE_GRANTS_MAX = 500;

/** Each subject kind whose things have a readable name, and how to read a page of them. */
const NAMED: Partial<Record<string, (ids: string[]) => Promise<{ id: string; name: string }[]>>> = {
    "task.space": (ids) =>
        prisma.taskSpace.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
    "note.space": (ids) =>
        prisma.noteSpace.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
    "chat.space": (ids) =>
        prisma.chatSpace.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
    "remote-desktops.computer": (ids) =>
        prisma.remoteComputer.findMany({
            where: { id: { in: ids } },
            select: { id: true, name: true }
        })
};

/** The readable names of these things, keyed `subject:id`: one query per kind
 *  that has a name, none for the kinds that do not. */
export async function subjectNames(
    things: readonly { subject: string; subjectId: string }[]
): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const bySubject = new Map<string, string[]>();
    for (const thing of things)
        bySubject.set(thing.subject, [...(bySubject.get(thing.subject) ?? []), thing.subjectId]);
    await Promise.all(
        [...bySubject].map(async ([subject, ids]) => {
            const read = NAMED[subject];
            if (!read) return;
            for (const row of await read([...new Set(ids)]))
                names.set(`${subject}:${row.id}`, row.name);
        })
    );
    return names;
}

/**
 * Everybody off the roster who holds a grant on one of this organization's
 * things, with what each holds, oldest grant first. Grants that have run out
 * (past their end date or out of uses) are left off. Bounded: the newest
 * `OUTSIDE_GRANTS_MAX` such grants at most, the roster excluded before the limit.
 */
export async function outsideCollaborators(
    orgId: string,
    now = new Date()
): Promise<OutsideCollaboratorView[]> {
    const picked = await prisma.$queryRaw<{ id: string }[]>`
        SELECT g."id" FROM "AccessGrant" g
        WHERE g."orgId" = ${orgId}::uuid
          AND g."principalType" = 'user'
          AND (g."endsAt" IS NULL OR g."endsAt" >= ${now})
          AND (g."maxUses" IS NULL OR g."uses" < g."maxUses")
          AND NOT EXISTS (SELECT 1 FROM "OrganizationMember" m WHERE m."orgId" = g."orgId" AND m."userId" = g."principalId")
          AND NOT EXISTS (SELECT 1 FROM "Organization" o WHERE o."id" = g."orgId" AND o."ownerId" = g."principalId")
        ORDER BY g."createdAt" DESC, g."id" DESC
        LIMIT ${OUTSIDE_GRANTS_MAX}`;
    if (picked.length === 0) return [];
    const outside = await prisma.accessGrant.findMany({
        where: { id: { in: picked.map((row) => row.id) } },
        select: {
            id: true,
            subjectType: true,
            subjectId: true,
            principalId: true,
            capability: true,
            createdAt: true
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    });
    if (outside.length === 0) return [];
    const people = await prisma.user.findMany({
        where: { id: { in: [...new Set(outside.map((grant) => grant.principalId))] } },
        select: { id: true, name: true, username: true, image: true }
    });

    const names = await subjectNames(
        outside.map((grant) => ({ subject: grant.subjectType, subjectId: grant.subjectId }))
    );

    const person = new Map(people.map((row) => [row.id, row]));
    const grouped = new Map<string, OutsideCollaboratorView>();
    for (const grant of outside) {
        const account = person.get(grant.principalId);
        if (!account) continue;
        const entry = grouped.get(account.id) ?? {
            userId: account.id,
            name: account.name || (account.username ? `@${account.username}` : ""),
            username: account.username,
            image: account.image,
            grants: []
        };
        entry.grants.push({
            grantId: grant.id,
            subject: grant.subjectType,
            subjectId: grant.subjectId,
            name: names.get(`${grant.subjectType}:${grant.subjectId}`) ?? null,
            capability: grant.capability,
            createdAt: grant.createdAt
        });
        grouped.set(account.id, entry);
    }
    return [...grouped.values()].sort((left, right) => left.name.localeCompare(right.name));
}

/** How many of each kind one search of an organization's things answers. */
export const ORG_THINGS_PER_KIND = 8;

/** Each kind of an organization's things that can be found by name, filtered by
 *  owner and name in the database. */
const SEARCHABLE: Partial<
    Record<
        string,
        (orgId: string, term: string, take: number) => Promise<{ id: string; name: string }[]>
    >
> = {
    "task.space": (orgId, term, take) =>
        prisma.taskSpace.findMany({
            where: { orgId, name: { contains: term, mode: "insensitive" } },
            orderBy: { name: "asc" },
            take,
            select: { id: true, name: true }
        }),
    "note.space": (orgId, term, take) =>
        prisma.noteSpace.findMany({
            where: { orgId, name: { contains: term, mode: "insensitive" } },
            orderBy: { name: "asc" },
            take,
            select: { id: true, name: true }
        }),
    "chat.space": (orgId, term, take) =>
        prisma.chatSpace.findMany({
            where: { orgId, name: { contains: term, mode: "insensitive" } },
            orderBy: { name: "asc" },
            take,
            select: { id: true, name: true }
        }),
    "remote-desktops.computer": (orgId, term, take) =>
        prisma.remoteComputer.findMany({
            where: { orgId, name: { contains: term, mode: "insensitive" } },
            orderBy: { name: "asc" },
            take,
            select: { id: true, name: true }
        })
};

/** One of an organization's things found by name. */
export interface OrgThing {
    readonly subject: string;
    readonly subjectId: string;
    readonly name: string;
}

/** The organization's things whose name contains `term`, a bounded handful per
 *  kind, for handing one to a member from their page. Who may share each is the
 *  caller's to check (`requireMayShare`), as every share dialog does. */
export async function findOrgThings(orgId: string, term: string): Promise<OrgThing[]> {
    const found = await Promise.all(
        Object.entries(SEARCHABLE).map(async ([subject, search]) =>
            (await search!(orgId, term, ORG_THINGS_PER_KIND)).map((row) => ({
                subject,
                subjectId: row.id,
                name: row.name
            }))
        )
    );
    return found.flat();
}
