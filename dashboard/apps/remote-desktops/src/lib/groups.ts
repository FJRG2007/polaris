/**
 * Groups of computers: the rail's list with counts, and making, renaming and
 * deleting a group, and filing computers in one. A group belongs to the shelf it
 * was made on (null is the personal shelf) and holds that shelf's computers only.
 *
 * Managing a group is managing the shelf's computers: the same Polaris
 * permission and, for an organization, the same organization permission
 * (`managesIn`), read live. Everybody else sees the groups that hold a
 * computer they may open, and the count of those computers only.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { RemoteRefusal } from "./outcome";
import { currentShelf, managesIn } from "./access";
import { MAX_SHARED, computerWhere } from "./computer-query";
import { computerQuerySchema, COMPUTER_SUBJECT } from "../model/computers";
import { MAX_GROUPS, MAX_GROUP_DEPTH, type GroupList, type GroupView } from "../model/groups";

type SessionUser = Awaited<ReturnType<typeof host.session.requireUser>>;

const GROUP_FIELDS = { id: true, name: true, parentId: true, orgId: true } as const;

/** The group and the groups inside it, when it is on this shelf; empty otherwise. */
export async function groupScope(orgId: string | null, groupId: string): Promise<string[]> {
    const group = await prisma.remoteComputerGroup.findUnique({ where: { id: groupId }, select: { id: true, orgId: true } });
    if (!group || (group.orgId ?? null) !== orgId) return [];
    const inner = await prisma.remoteComputerGroup.findMany({ where: { parentId: group.id }, select: { id: true } });
    return [group.id, ...inner.map((one) => one.id)];
}

/** The groups of the open shelf, each with the computers this reader sees in it. */
export async function listGroups(user: SessionUser): Promise<GroupList> {
    const shelf = await currentShelf(user);
    const rows = await prisma.remoteComputerGroup.findMany({
        where: { orgId: shelf.orgId },
        select: GROUP_FIELDS,
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take: MAX_GROUPS
    });
    const sharedIds = shelf.manager ? [] : [...(await host.accessGrants.grantedSubjects(user.id, COMPUTER_SUBJECT)).keys()].slice(0, MAX_SHARED);
    const counts = new Map<string | null, number>();
    if (shelf.manager || sharedIds.length > 0) {
        const where = computerWhere(computerQuerySchema.parse({}), { manager: shelf.manager, userId: user.id, orgId: shelf.orgId, sharedIds });
        const grouped = await prisma.remoteComputer.groupBy({ by: ["groupId"], where, _count: { _all: true } });
        for (const row of grouped) counts.set(row.groupId, row._count._all);
    }
    const direct = (id: string) => counts.get(id) ?? 0;
    const all = rows.map((row) => ({
        id: row.id,
        name: row.name,
        parentId: row.parentId,
        count: direct(row.id) + rows.filter((inner) => inner.parentId === row.id).reduce((sum, inner) => sum + direct(inner.id), 0)
    }));
    // Somebody who cannot manage sees only the groups with something of theirs in them.
    const groups: GroupView[] = shelf.manager ? all : all.filter((group) => group.count > 0);
    const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
    return { groups, ungrouped: counts.get(null) ?? 0, total };
}

/** The shelf the caller manages, or a refusal. */
async function managedShelf(user: SessionUser) {
    const shelf = await currentShelf(user);
    if (!shelf.manager) throw new RemoteRefusal("errors.forbidden");
    return shelf;
}

/** A group the caller manages where it is, or not found. */
async function managedGroup(user: SessionUser, id: string) {
    const group = await prisma.remoteComputerGroup.findUnique({ where: { id }, select: GROUP_FIELDS });
    if (!group || !(await managesIn(user, group.orgId ?? null))) throw new RemoteRefusal("errors.notFound");
    return group;
}

/** Another group beside it (same shelf and parent) already has this name, in any casing. */
async function nameTaken(orgId: string | null, parentId: string | null, name: string, exceptId: string | null): Promise<boolean> {
    const twin = await prisma.remoteComputerGroup.findFirst({
        where: { orgId, parentId, name: { equals: name, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) },
        select: { id: true }
    });
    return twin !== null;
}

export async function createGroup(user: SessionUser, input: { name: string; parentId: string | null }): Promise<GroupView> {
    const shelf = await managedShelf(user);
    if (input.parentId) {
        const parent = await prisma.remoteComputerGroup.findUnique({ where: { id: input.parentId }, select: GROUP_FIELDS });
        if (!parent || (parent.orgId ?? null) !== shelf.orgId) throw new RemoteRefusal("errors.notFound");
        // One level: a group inside a group is the deepest there is.
        if (MAX_GROUP_DEPTH < 1 || parent.parentId) throw new RemoteRefusal("errors.groupDepth");
    }
    if ((await prisma.remoteComputerGroup.count({ where: { orgId: shelf.orgId } })) >= MAX_GROUPS) throw new RemoteRefusal("errors.groupLimit");
    if (await nameTaken(shelf.orgId, input.parentId, input.name, null)) throw new RemoteRefusal("errors.groupNameTaken");
    const row = await prisma.remoteComputerGroup.create({
        data: { name: input.name, orgId: shelf.orgId, createdById: user.id, parentId: input.parentId },
        select: GROUP_FIELDS
    });
    await host.auditService.recordAudit({ actorId: user.id, action: "remote-desktops.group.create", targetType: "RemoteComputerGroup", targetId: row.id });
    return { id: row.id, name: row.name, parentId: row.parentId, count: 0 };
}

export async function renameGroup(user: SessionUser, input: { id: string; name: string }): Promise<void> {
    const group = await managedGroup(user, input.id);
    if (await nameTaken(group.orgId ?? null, group.parentId, input.name, group.id)) throw new RemoteRefusal("errors.groupNameTaken");
    await prisma.remoteComputerGroup.update({ where: { id: group.id }, data: { name: input.name }, select: { id: true } });
    await host.auditService.recordAudit({ actorId: user.id, action: "remote-desktops.group.rename", targetType: "RemoteComputerGroup", targetId: group.id });
}

/** Delete a group: its computers stay, ungrouped; the groups inside it go with it. */
export async function deleteGroup(user: SessionUser, id: string): Promise<void> {
    const group = await managedGroup(user, id);
    await prisma.remoteComputerGroup.delete({ where: { id: group.id }, select: { id: true } });
    await host.auditService.recordAudit({ actorId: user.id, action: "remote-desktops.group.delete", targetType: "RemoteComputerGroup", targetId: group.id });
}

/**
 * File computers in a group (null: out of every group). All of them must be on
 * one shelf the caller manages, and the group on that same shelf; otherwise
 * nothing moves.
 */
export async function moveComputers(user: SessionUser, ids: readonly string[], groupId: string | null): Promise<number> {
    const unique = [...new Set(ids)];
    const rows = await prisma.remoteComputer.findMany({ where: { id: { in: unique } }, select: { id: true, orgId: true } });
    if (rows.length !== unique.length) throw new RemoteRefusal("errors.notFound");
    const shelves = new Set(rows.map((row) => row.orgId ?? null));
    if (shelves.size !== 1) throw new RemoteRefusal("errors.notFound");
    const orgId = [...shelves][0]!;
    if (!(await managesIn(user, orgId))) throw new RemoteRefusal("errors.notFound");
    if (groupId) {
        const group = await prisma.remoteComputerGroup.findUnique({ where: { id: groupId }, select: { orgId: true } });
        if (!group || (group.orgId ?? null) !== orgId) throw new RemoteRefusal("errors.notFound");
    }
    await prisma.remoteComputer.updateMany({ where: { id: { in: unique }, orgId }, data: { groupId } });
    await host.auditService.recordAudit({
        actorId: user.id,
        action: "remote-desktops.computer.group",
        targetType: "RemoteComputer",
        targetId: unique[0]!,
        metadata: { computers: unique.length, groupId }
    });
    return unique.length;
}
