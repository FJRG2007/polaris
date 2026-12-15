/**
 * The containers: spaces, folders, lists, and the vocabulary a space shares
 * across them (statuses, tags, custom fields, members).
 *
 * Authorization is the caller's job (see access.ts). What this module owns is
 * keeping the containers coherent: a new space is never empty, a status is never
 * deleted out from under the tasks holding it, and a reference prefix is never
 * handed to two spaces.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import type { SpaceAccess, TaskScope } from "./access";
import { grantedSubjects } from "@/lib/access/grants";
import { forgetSubject } from "@/lib/access/forget";
import { TaskRefusal, folderMoveRefusal } from "./refusal";
import { statusNameKey } from "./status-name";

// ---------------------------------------------------------------------------
// The sidebar tree
// ---------------------------------------------------------------------------

export interface ListSummary {
    readonly id: string;
    readonly name: string;
    readonly folderId: string | null;
    readonly color: string | null;
    readonly openCount: number;
    readonly totalCount: number;
    /** True when the list holds nothing at all - archived tasks and subtasks
     *  included - so deleting it destroys no work. The counts above only cover
     *  what the sidebar shows, which is not the same question. */
    readonly empty: boolean;
}

/** Folders come back flat with their parent, and the sidebar nests them through
 *  the same `buildFolderTree` the server would use. Sending the nesting already
 *  built would mean two shapes of the same tree to keep in step. */
export interface FolderSummary {
    readonly id: string;
    readonly name: string;
    readonly parentId: string | null;
    readonly lists: ListSummary[];
    /** What the reader may do in this branch. Equal to the space role except in
     *  a space they only reach through a grant, where each branch can differ. */
    readonly role: SpaceAccess;
}

export interface SpaceTreeView {
    readonly id: string;
    readonly name: string;
    readonly prefix: string;
    readonly color: string;
    readonly visibility: core.SpaceVisibility;
    readonly role: SpaceAccess;
    readonly folders: FolderSummary[];
    /** Lists that sit at the space root rather than in a folder. */
    readonly lists: ListSummary[];
    /** True when the actor only reaches part of this space through a folder
     *  grant, so the sidebar can hide the space-wide controls. */
    readonly partial: boolean;
}

/**
 * Everything the left rail draws, for every space the actor can see, in one
 * round trip. Counts come from grouped queries rather than a count per list, so
 * a workspace with forty lists still costs four statements.
 *
 * A space the actor only reaches through a folder grant is pruned to that
 * branch: the folders outside it and the lists at the space root never leave the
 * server, so the sidebar cannot show a client the client beside them.
 */
export async function listSpaceTree(
    userId: string,
    scope: TaskScope,
    isAdmin: boolean
): Promise<SpaceTreeView[]> {
    const spaceIds = [...scope.spaceIds, ...scope.partialSpaceIds];
    if (spaceIds.length === 0) return [];

    const partialSpaces = new Set(scope.partialSpaceIds);
    const grantedListIds = new Set(scope.listIds);

    const [spaces, lists, counts, occupied, granted] = await Promise.all([
        prisma.taskSpace.findMany({
            where: { id: { in: spaceIds } },
            orderBy: [{ order: "asc" }, { createdAt: "asc" }],
            select: {
                id: true,
                name: true,
                prefix: true,
                color: true,
                visibility: true,
                ownerId: true,
                folders: {
                    where: { archived: false },
                    orderBy: [{ order: "asc" }, { createdAt: "asc" }],
                    select: { id: true, name: true, parentId: true }
                }
            }
        }),
        prisma.taskList.findMany({
            where: { spaceId: { in: spaceIds }, archived: false },
            orderBy: [{ order: "asc" }, { createdAt: "asc" }],
            select: { id: true, spaceId: true, folderId: true, name: true, color: true }
        }),
        prisma.task.groupBy({
            by: ["listId", "statusId"],
            where: { spaceId: { in: spaceIds }, archived: false, parentId: null },
            _count: { _all: true }
        }),
        // Which lists hold anything at all. The counts above leave out archived
        // work and subtasks, which a delete still takes with it, so they cannot
        // answer whether a list is safe to drop without reading the name back.
        prisma.task.groupBy({
            by: ["listId"],
            where: { spaceId: { in: spaceIds } },
            _count: { _all: true }
        }),
        // The role a space was handed to this reader with, as a person, on a
        // team or in a role - the same grants `resolveSpaceRole` reads.
        grantedSubjects(userId, "task.space")
    ]);

    const finishedStatusIds = await finishedStatuses(spaceIds);
    const totals = new Map<string, { open: number; total: number }>();
    for (const row of counts) {
        const bucket = totals.get(row.listId) ?? { open: 0, total: 0 };
        bucket.total += row._count._all;
        if (!row.statusId || !finishedStatusIds.has(row.statusId)) bucket.open += row._count._all;
        totals.set(row.listId, bucket);
    }

    const holding = new Set(occupied.map((row) => row.listId));

    const summarize = (list: (typeof lists)[number]): ListSummary => {
        const bucket = totals.get(list.id);
        return {
            id: list.id,
            name: list.name,
            folderId: list.folderId,
            color: list.color,
            openCount: bucket?.open ?? 0,
            totalCount: bucket?.total ?? 0,
            empty: !holding.has(list.id)
        };
    };

    return spaces.map((space) => {
        const partial = partialSpaces.has(space.id);
        const folders = partial
            ? space.folders.filter((folder) => scope.folderRoles[folder.id] !== undefined)
            : space.folders;
        const own = lists
            .filter((list) => list.spaceId === space.id)
            .filter((list) => !partial || grantedListIds.has(list.id));
        const spaceRole: SpaceAccess =
            space.ownerId === userId || isAdmin
                ? "owner"
                : ((granted.get(space.id) as core.SpaceRole | undefined) ?? "guest");
        // In a partial space the space role means nothing - what the reader may
        // do is whatever their strongest grant gives them.
        const role: SpaceAccess = partial
            ? folders.reduce<core.SpaceRole>(
                  (best, folder) =>
                      core.strongerRole(best, scope.folderRoles[folder.id] as core.SpaceRole),
                  "guest"
              )
            : spaceRole;
        return {
            id: space.id,
            name: space.name,
            prefix: space.prefix,
            color: space.color,
            visibility: space.visibility as core.SpaceVisibility,
            role,
            folders: folders.map((folder) => ({
                id: folder.id,
                name: folder.name,
                // A granted branch's top folder keeps its real parent id, which
                // no longer resolves in the pruned set. buildFolderTree treats a
                // missing parent as a root, so the branch draws from its top.
                parentId: folder.parentId,
                lists: own.filter((list) => list.folderId === folder.id).map(summarize),
                role: partial ? (scope.folderRoles[folder.id] as core.SpaceRole) : spaceRole
            })),
            lists: partial ? [] : own.filter((list) => list.folderId === null).map(summarize),
            partial
        };
    });
}

/** The status ids that mean "finished" across a set of spaces. */
export async function finishedStatuses(spaceIds: string[]): Promise<Set<string>> {
    const statuses = await prisma.taskStatus.findMany({
        where: { spaceId: { in: spaceIds }, type: { in: ["done", "closed"] } },
        select: { id: true }
    });
    return new Set(statuses.map((status) => status.id));
}

// ---------------------------------------------------------------------------
// Spaces
// ---------------------------------------------------------------------------

/**
 * A prefix nobody else holds. The derived one wins when it is free; otherwise a
 * digit is appended, because "ENG2" still reads as engineering while a random
 * suffix does not.
 */
async function uniquePrefix(name: string): Promise<string> {
    const base = core.deriveSpacePrefix(name);
    for (let attempt = 0; attempt < 100; attempt += 1) {
        const candidate = attempt === 0 ? base : `${base}${attempt + 1}`;
        const taken = await prisma.taskSpace.findUnique({
            where: { prefix: candidate },
            select: { id: true }
        });
        if (!taken) return candidate;
    }
    // A hundred spaces sharing a derived prefix is not a real workspace, but a
    // collision must never be a crash.
    return `${base}${Date.now().toString(36).slice(-4).toUpperCase()}`;
}

/**
 * Create a space that is usable the moment it exists: the default statuses and
 * labels, one list, and a saved board view. An empty space with no workflow is a
 * dead end that every user then has to assemble by hand.
 */
export async function createSpace(
    ownerId: string,
    input: core.SpaceInput
): Promise<{ id: string; listId: string }> {
    const prefix = await uniquePrefix(input.name);
    const last = await prisma.taskSpace.findFirst({
        orderBy: { order: "desc" },
        select: { order: true }
    });

    return prisma.$transaction(async (tx) => {
        const space = await tx.taskSpace.create({
            data: {
                ownerId,
                // Null for a personal space. An organization's space still records
                // who made it, which is what keeps that person reaching it if they
                // later step down from running the organization.
                orgId: input.orgId,
                name: input.name,
                prefix,
                description: input.description,
                color: input.color,
                visibility: input.visibility,
                order: (last?.order ?? 0) + core.ORDER_STEP
            },
            select: { id: true }
        });

        await tx.taskStatus.createMany({
            data: core.DEFAULT_TASK_STATUSES.map((status, index) => ({
                spaceId: space.id,
                name: status.name,
                type: status.type,
                color: status.color,
                order: (index + 1) * core.ORDER_STEP
            }))
        });

        // The labels every space starts with. A brand-new space has none, so
        // nothing here can collide; the same defaults reach the spaces that
        // existed before them through the migration, which skips whatever a team
        // had already named for itself.
        await tx.taskTag.createMany({
            data: core.DEFAULT_TASK_TAGS.map((tag) => ({
                spaceId: space.id,
                name: tag.name,
                color: tag.color
            }))
        });

        const list = await tx.taskList.create({
            data: { spaceId: space.id, name: core.DEFAULT_LIST_NAME, order: core.ORDER_STEP },
            select: { id: true }
        });

        await tx.taskView.create({
            data: {
                ownerId,
                listId: list.id,
                name: "Board",
                type: "board",
                groupBy: "status",
                filter: JSON.stringify(core.EMPTY_FILTER)
            }
        });

        return { id: space.id, listId: list.id };
    });
}

export async function renameSpace(spaceId: string, name: string): Promise<void> {
    await prisma.taskSpace.update({ where: { id: spaceId }, data: { name } });
}

export async function updateSpace(spaceId: string, input: core.SpaceInput): Promise<void> {
    await prisma.taskSpace.update({
        where: { id: spaceId },
        data: {
            name: input.name,
            description: input.description,
            color: input.color,
            visibility: input.visibility
        }
    });
}

export async function setSpaceArchived(spaceId: string, archived: boolean): Promise<void> {
    await prisma.taskSpace.update({ where: { id: spaceId }, data: { archived } });
}

/** The folders and tasks cascade with the space; their grants, history,
 *  discussion and followers name them by id and do not, so they go here. */
export async function deleteSpace(spaceId: string): Promise<void> {
    const [folders, tasks] = await Promise.all([
        prisma.taskFolder.findMany({ where: { spaceId }, select: { id: true } }),
        prisma.task.findMany({ where: { spaceId }, select: { id: true } })
    ]);
    await prisma.taskSpace.delete({ where: { id: spaceId } });
    await forgetSubject(
        "task.task",
        tasks.map((task) => task.id)
    );
    await forgetSubject(
        "task.folder",
        folders.map((folder) => folder.id)
    );
    await forgetSubject("task.space", spaceId);
}

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------

/** A space's own name and id, for a dialog opened from a tree that has neither
 *  in a shape it can trust - the row's label is whatever was last typed into it,
 *  and a rename in another tab does not reach it. */
export async function getSpace(spaceId: string): Promise<{ id: string; name: string } | null> {
    return prisma.taskSpace.findUnique({
        where: { id: spaceId },
        select: { id: true, name: true }
    });
}

/**
 * Everybody a set of spaces has been handed to, as account ids: the people its
 * grants name, whoever is on a team they name and whoever holds a role they name
 * - on the space itself and on every folder inside it, since a task in a
 * client's folder has to be assignable to that client.
 *
 * Grants only. Who may reach a space is written by the share dialog into
 * AccessGrant, and the older TaskSpaceMember / TaskFolderMember / TaskSpaceTeam /
 * TaskFolderTeam rows were copied there by migration
 * 20270326000000_task_access_grants and are no longer read anywhere: reading
 * them here would keep offering somebody the dialog already took off.
 *
 * Bounded at `limit` people, which is more than any picker draws.
 */
export async function spaceGrantees(spaceIds: readonly string[], limit = 2_000): Promise<string[]> {
    if (spaceIds.length === 0) return [];
    const folders = await prisma.taskFolder.findMany({
        where: { spaceId: { in: [...spaceIds] } },
        select: { id: true }
    });
    const rows = await prisma.accessGrant.findMany({
        where: {
            principalType: { in: ["user", "team", "role"] },
            OR: [
                { subjectType: "task.space", subjectId: { in: [...spaceIds] } },
                ...(folders.length > 0
                    ? [
                          {
                              subjectType: "task.folder",
                              subjectId: { in: folders.map((folder) => folder.id) }
                          }
                      ]
                    : [])
            ]
        },
        select: { principalType: true, principalId: true }
    });
    const of = (kind: string) => [
        ...new Set(rows.filter((row) => row.principalType === kind).map((row) => row.principalId))
    ];
    const teamIds = of("team");
    const roleIds = of("role");
    const [teamMembers, roles] = await Promise.all([
        teamIds.length === 0
            ? []
            : prisma.teamMember.findMany({
                  where: { teamId: { in: teamIds } },
                  take: limit,
                  select: { userId: true }
              }),
        roleIds.length === 0
            ? []
            : prisma.orgRole.findMany({
                  where: { id: { in: roleIds } },
                  select: { orgId: true, slug: true }
              })
    ]);
    const roleHolders =
        roles.length === 0
            ? []
            : await prisma.organizationMember.findMany({
                  where: {
                      suspendedAt: null,
                      OR: roles.map((role) => ({ orgId: role.orgId, role: role.slug }))
                  },
                  take: limit,
                  select: { userId: true }
              });
    return [
        ...new Set([
            ...of("user"),
            ...teamMembers.map((row) => row.userId),
            ...roleHolders.map((row) => row.userId)
        ])
    ].slice(0, limit);
}

/**
 * The people a picker can offer for a space.
 *
 * Everyone who can reach it by being handed it: its owner, and everybody its
 * grants reach on the space or on any folder inside it (`spaceGrantees`) -
 * people, teams and roles alike, since a team grant is exactly as real a way in
 * as a personal one and work nobody can be assigned is work the team cannot run.
 */
export async function spacePeople(spaceId: string): Promise<{ id: string; name: string }[]> {
    const [space, granted] = await Promise.all([
        prisma.taskSpace.findUnique({
            where: { id: spaceId },
            select: { owner: { select: { id: true, name: true } } }
        }),
        spaceGrantees([spaceId])
    ]);
    const others = granted.filter((id) => id !== space?.owner.id);
    const users =
        others.length === 0
            ? []
            : await prisma.user.findMany({
                  where: { id: { in: others } },
                  select: { id: true, name: true }
              });
    return [...(space ? [space.owner] : []), ...users];
}

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------

/** One grant made further up than the folder being shared, for the read-only
 *  "through" list under the share dialog. */
export interface InheritedGrantView {
    readonly principalType: string;
    readonly principalId: string;
    readonly name: string;
    readonly capability: core.SpaceRole;
    /** The folder or the space it was made on. */
    readonly through: string;
}

export interface FolderDetail {
    readonly id: string;
    readonly spaceId: string;
    readonly parentId: string | null;
    readonly name: string;
    /** Root first, this folder last, for a breadcrumb. */
    readonly path: { id: string; name: string }[];
}

export async function getFolder(folderId: string): Promise<FolderDetail | null> {
    const folder = await prisma.taskFolder.findUnique({
        where: { id: folderId },
        select: { id: true, spaceId: true, parentId: true, name: true }
    });
    if (!folder) return null;
    const folders = await prisma.taskFolder.findMany({
        where: { spaceId: folder.spaceId },
        select: { id: true, parentId: true, name: true }
    });
    return {
        id: folder.id,
        spaceId: folder.spaceId,
        parentId: folder.parentId,
        name: folder.name,
        path: core
            .folderAncestors(folders, folderId)
            .map((entry) => ({ id: entry.id, name: entry.name }))
    };
}

/**
 * Who reaches this folder through a grant made further up: on a folder it sits
 * in, or on the space itself. The grants made on the folder are the share
 * dialog's own list; these are the ones it cannot change from here and has to
 * show anyway, because without them somebody reads an empty list and re-invites
 * a person who is already there through the client above.
 */
export async function inheritedFolderGrants(
    folder: FolderDetail,
    spaceName: string
): Promise<InheritedGrantView[]> {
    const above = folder.path.filter((entry) => entry.id !== folder.id);
    const names = new Map(above.map((entry) => [entry.id, entry.name]));
    const rows = await prisma.accessGrant.findMany({
        where: {
            principalType: { in: ["user", "team", "role"] },
            OR: [
                { subjectType: "task.space", subjectId: folder.spaceId },
                ...(above.length > 0
                    ? [
                          {
                              subjectType: "task.folder",
                              subjectId: { in: above.map((entry) => entry.id) }
                          }
                      ]
                    : [])
            ]
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: core.MAX_GRANTS_PER_SUBJECT,
        select: {
            subjectType: true,
            subjectId: true,
            principalType: true,
            principalId: true,
            capability: true
        }
    });
    const ids = (kind: string) =>
        rows.filter((row) => row.principalType === kind).map((row) => row.principalId);
    const [users, teams, roles] = await Promise.all([
        prisma.user.findMany({
            where: { id: { in: ids("user") } },
            select: { id: true, name: true, username: true }
        }),
        prisma.team.findMany({
            where: { id: { in: ids("team") } },
            select: { id: true, name: true }
        }),
        prisma.orgRole.findMany({
            where: { id: { in: ids("role") } },
            select: { id: true, name: true }
        })
    ]);
    const named = new Map<string, string>();
    for (const user of users) named.set(`user:${user.id}`, user.name || user.username || "");
    for (const team of teams) named.set(`team:${team.id}`, team.name);
    for (const role of roles) named.set(`role:${role.id}`, role.name);
    // A grant whose principal is gone reaches nobody, so it is not drawn.
    return rows.flatMap((row) => {
        const name = named.get(`${row.principalType}:${row.principalId}`);
        if (!name || !core.isSpaceRole(row.capability)) return [];
        return [
            {
                principalType: row.principalType,
                principalId: row.principalId,
                name,
                capability: row.capability,
                through:
                    row.subjectType === "task.space"
                        ? spaceName
                        : (names.get(row.subjectId) ?? spaceName)
            }
        ];
    });
}
// ---------------------------------------------------------------------------
// Folders and lists
// ---------------------------------------------------------------------------

/** The next order key at the end of a container, so a new folder or list lands
 *  last among its own siblings rather than last in the whole space. */
async function nextOrder(
    model: "folder" | "list",
    spaceId: string,
    parentId: string | null
): Promise<number> {
    const last =
        model === "folder"
            ? await prisma.taskFolder.findFirst({
                  where: { spaceId, parentId },
                  orderBy: { order: "desc" },
                  select: { order: true }
              })
            : await prisma.taskList.findFirst({
                  where: { spaceId, folderId: parentId },
                  orderBy: { order: "desc" },
                  select: { order: true }
              });
    return (last?.order ?? 0) + core.ORDER_STEP;
}

/**
 * The order key for a container dropped between two neighbors, re-spacing the
 * siblings first when the gap has become too thin to split honestly. Returns
 * null when a neighbor named by the client has since disappeared, so the caller
 * refuses the drop rather than writing an order derived from nothing.
 */
async function orderForDrop(
    model: "folder" | "list",
    spaceId: string,
    parentId: string | null,
    move: core.ContainerMove
): Promise<number | null> {
    const read = async (id: string): Promise<number | null> => {
        const row =
            model === "folder"
                ? await prisma.taskFolder.findUnique({ where: { id }, select: { order: true } })
                : await prisma.taskList.findUnique({ where: { id }, select: { order: true } });
        return row?.order ?? null;
    };

    const before = move.beforeId ? await read(move.beforeId) : null;
    const after = move.afterId ? await read(move.afterId) : null;
    if ((move.beforeId && before === null) || (move.afterId && after === null)) return null;

    if (!core.needsRebalance(before, after)) {
        return before === null && after === null
            ? await nextOrder(model, spaceId, parentId)
            : core.orderBetween(before, after);
    }

    // Too tight to split: re-space the whole container, then read the two
    // neighbors again so the drop lands in the gap that now exists.
    await rebalanceContainer(model, spaceId, parentId);
    const spacedBefore = move.beforeId ? await read(move.beforeId) : null;
    const spacedAfter = move.afterId ? await read(move.afterId) : null;
    return core.orderBetween(spacedBefore, spacedAfter);
}

/** Evenly re-space one container's children after their gaps have collapsed. */
async function rebalanceContainer(
    model: "folder" | "list",
    spaceId: string,
    parentId: string | null
): Promise<void> {
    const siblings =
        model === "folder"
            ? await prisma.taskFolder.findMany({
                  where: { spaceId, parentId },
                  orderBy: [{ order: "asc" }, { createdAt: "asc" }],
                  select: { id: true }
              })
            : await prisma.taskList.findMany({
                  where: { spaceId, folderId: parentId },
                  orderBy: [{ order: "asc" }, { createdAt: "asc" }],
                  select: { id: true }
              });
    const orders = core.rebalanceOrders(siblings.length);
    await prisma.$transaction(
        siblings.map((row, index) =>
            model === "folder"
                ? prisma.taskFolder.update({
                      where: { id: row.id },
                      data: { order: orders[index] }
                  })
                : prisma.taskList.update({ where: { id: row.id }, data: { order: orders[index] } })
        )
    );
}

export async function createFolder(input: core.FolderInput): Promise<string> {
    if (input.parentId) {
        const parent = await prisma.taskFolder.findUnique({
            where: { id: input.parentId },
            select: { spaceId: true }
        });
        if (!parent || parent.spaceId !== input.spaceId)
            throw new TaskRefusal("refusals.folderNotInSpace");
        const folders = await spaceFolders(input.spaceId);
        if (core.folderDepth(folders, input.parentId) + 1 >= core.FOLDER_DEPTH_LIMIT) {
            throw new TaskRefusal("refusals.folderTooDeep", { limit: core.FOLDER_DEPTH_LIMIT });
        }
    }
    const folder = await prisma.taskFolder.create({
        data: {
            spaceId: input.spaceId,
            parentId: input.parentId,
            name: input.name,
            order: await nextOrder("folder", input.spaceId, input.parentId)
        },
        select: { id: true }
    });
    return folder.id;
}

export async function renameFolder(folderId: string, name: string): Promise<void> {
    await prisma.taskFolder.update({ where: { id: folderId }, data: { name } });
}

/** Every folder in a space, as the tree math wants them. */
async function spaceFolders(spaceId: string): Promise<{ id: string; parentId: string | null }[]> {
    return prisma.taskFolder.findMany({ where: { spaceId }, select: { id: true, parentId: true } });
}

/**
 * Move a folder to a new parent, a new position among its siblings, or both.
 * The refusals live in the engine so a drag can gray out an illegal drop with
 * the same rule that rejects it here.
 */
export async function moveFolder(
    spaceId: string,
    folderId: string,
    move: core.ContainerMove
): Promise<void> {
    const folders = await spaceFolders(spaceId);
    if (move.parentId && !folders.some((folder) => folder.id === move.parentId)) {
        throw new TaskRefusal("refusals.folderNotInSpace");
    }
    const refusal = core.folderMoveRefusal(folders, folderId, move.parentId);
    if (refusal) throw folderMoveRefusal(refusal, core.FOLDER_DEPTH_LIMIT);

    const order = await orderForDrop("folder", spaceId, move.parentId, move);
    if (order === null) throw new TaskRefusal("refusals.spotMoved");
    await prisma.taskFolder.update({
        where: { id: folderId },
        data: { parentId: move.parentId, order }
    });
}

/** Move a list into a folder (or back to the space root) and position it. */
export async function moveList(
    spaceId: string,
    listId: string,
    move: core.ContainerMove
): Promise<void> {
    if (move.parentId) {
        const parent = await prisma.taskFolder.findUnique({
            where: { id: move.parentId },
            select: { spaceId: true }
        });
        if (!parent || parent.spaceId !== spaceId)
            throw new TaskRefusal("refusals.folderNotInSpace");
    }
    const order = await orderForDrop("list", spaceId, move.parentId, move);
    if (order === null) throw new TaskRefusal("refusals.spotMoved");
    await prisma.taskList.update({
        where: { id: listId },
        data: { folderId: move.parentId, order }
    });
}

/**
 * Deleting a folder keeps everything that was inside it and lifts it one level,
 * to the deleted folder's own parent. A folder is an arrangement, not the owner
 * of the work inside it, and the alternative - the database cascade - would take
 * a client's whole project tree down with a mis-click on the client.
 */
export async function deleteFolder(folderId: string): Promise<void> {
    const folder = await prisma.taskFolder.findUnique({
        where: { id: folderId },
        select: { parentId: true }
    });
    if (!folder) return;
    await prisma.$transaction([
        prisma.taskFolder.updateMany({
            where: { parentId: folderId },
            data: { parentId: folder.parentId }
        }),
        prisma.taskList.updateMany({ where: { folderId }, data: { folderId: folder.parentId } }),
        // Pages and sprints move up with everything else. The database clears
        // the link on its own, which would quietly promote a client's page to
        // the whole space; lifting it explicitly keeps it where it belongs.
        prisma.taskDoc.updateMany({ where: { folderId }, data: { folderId: folder.parentId } }),
        prisma.taskSprint.updateMany({ where: { folderId }, data: { folderId: folder.parentId } }),
        prisma.taskFolder.delete({ where: { id: folderId } })
    ]);
    // What was inside stays; what was lent of the folder itself goes with it.
    await forgetSubject("task.folder", folderId);
}

/** Everything a create dialog opened from the sidebar needs: the vocabulary of
 *  one space, and the lists a new task could go into. */
export interface CreateContext {
    readonly spaceId: string;
    readonly statuses: StatusView[];
    readonly tags: TagView[];
    readonly people: { id: string; name: string }[];
    readonly lists: { id: string; name: string }[];
}

/**
 * The lists inside a folder, including the ones in the folders under it, so a
 * task created from a project folder can be dropped into any list that project
 * holds. A null folder means the whole space.
 */
export async function branchLists(
    spaceId: string,
    folderId: string | null
): Promise<{ id: string; name: string }[]> {
    if (!folderId) {
        return prisma.taskList.findMany({
            where: { spaceId, archived: false },
            orderBy: [{ order: "asc" }, { createdAt: "asc" }],
            select: { id: true, name: true }
        });
    }
    const branch = core.folderBranch(await spaceFolders(spaceId), folderId);
    return prisma.taskList.findMany({
        where: { spaceId, archived: false, folderId: { in: [...branch] } },
        orderBy: [{ order: "asc" }, { createdAt: "asc" }],
        select: { id: true, name: true }
    });
}

export async function createList(input: core.ListInput): Promise<string> {
    if (input.folderId) {
        const parent = await prisma.taskFolder.findUnique({
            where: { id: input.folderId },
            select: { spaceId: true }
        });
        if (!parent || parent.spaceId !== input.spaceId)
            throw new TaskRefusal("refusals.folderNotInSpace");
    }
    const list = await prisma.taskList.create({
        data: {
            spaceId: input.spaceId,
            folderId: input.folderId,
            name: input.name,
            description: input.description,
            color: input.color ?? null,
            startDate: input.startDate ? new Date(input.startDate) : null,
            dueDate: input.dueDate ? new Date(input.dueDate) : null,
            order: await nextOrder("list", input.spaceId, input.folderId)
        },
        select: { id: true }
    });
    return list.id;
}

/**
 * Where a task asked for here goes, making the list if there is none.
 *
 * A folder holds tasks through a list, which is an arrangement people should not
 * have to know about before they can write down the first thing. Asking for a
 * task in a container that holds no list used to be refused with "make one
 * first"; the list is made here instead, named the same as the one a new space
 * starts with, so the two are the same thing however they came about.
 */
export async function ensureList(input: core.ListInput): Promise<{ id: string; name: string }> {
    const existing = await branchLists(input.spaceId, input.folderId);
    const first = existing[0];
    if (first) return first;
    const id = await createList(input);
    return { id, name: input.name };
}

export async function renameList(listId: string, name: string): Promise<void> {
    await prisma.taskList.update({ where: { id: listId }, data: { name } });
}

export async function updateList(
    listId: string,
    input: Omit<core.ListInput, "spaceId">
): Promise<void> {
    await prisma.taskList.update({
        where: { id: listId },
        data: {
            folderId: input.folderId,
            name: input.name,
            description: input.description,
            color: input.color ?? null,
            startDate: input.startDate ? new Date(input.startDate) : null,
            dueDate: input.dueDate ? new Date(input.dueDate) : null
        }
    });
}

/** A list's tasks cascade with it; what names them by id goes here. */
export async function deleteList(listId: string): Promise<void> {
    const tasks = await prisma.task.findMany({ where: { listId }, select: { id: true } });
    await prisma.taskList.delete({ where: { id: listId } });
    await forgetSubject(
        "task.task",
        tasks.map((task) => task.id)
    );
}

export interface ListDetail {
    readonly id: string;
    readonly spaceId: string;
    readonly spaceName: string;
    readonly spacePrefix: string;
    readonly folderId: string | null;
    readonly folderName: string | null;
    readonly name: string;
    readonly description: string;
    readonly color: string | null;
    readonly startDate: string | null;
    readonly dueDate: string | null;
}

export async function getList(listId: string): Promise<ListDetail | null> {
    const list = await prisma.taskList.findUnique({
        where: { id: listId },
        select: {
            id: true,
            spaceId: true,
            folderId: true,
            name: true,
            description: true,
            color: true,
            startDate: true,
            dueDate: true,
            space: { select: { name: true, prefix: true } },
            folder: { select: { name: true } }
        }
    });
    if (!list) return null;
    return {
        id: list.id,
        spaceId: list.spaceId,
        spaceName: list.space.name,
        spacePrefix: list.space.prefix,
        folderId: list.folderId,
        folderName: list.folder?.name ?? null,
        name: list.name,
        description: list.description,
        color: list.color,
        startDate: list.startDate?.toISOString() ?? null,
        dueDate: list.dueDate?.toISOString() ?? null
    };
}

// ---------------------------------------------------------------------------
// Statuses
// ---------------------------------------------------------------------------

export interface StatusView {
    readonly id: string;
    readonly name: string;
    readonly type: core.TaskStatusType;
    readonly color: string;
    readonly order: number;
}

export async function listStatuses(spaceId: string): Promise<StatusView[]> {
    return (await listStatusesFor([spaceId]))[spaceId] ?? [];
}

/** Every listed space's statuses in one read, keyed by space. */
export async function listStatusesFor(
    spaceIds: readonly string[]
): Promise<Record<string, StatusView[]>> {
    const statuses: Record<string, StatusView[]> = {};
    if (spaceIds.length === 0) return statuses;
    const found = await prisma.taskStatus.findMany({
        where: { spaceId: { in: [...spaceIds] } },
        select: { id: true, spaceId: true, name: true, type: true, color: true, order: true },
        orderBy: [{ order: "asc" }, { createdAt: "asc" }]
    });
    for (const status of found) {
        (statuses[status.spaceId] ??= []).push({
            id: status.id,
            name: status.name,
            type: status.type as core.TaskStatusType,
            color: status.color,
            order: status.order
        });
    }
    return statuses;
}

/**
 * Refuse a status name the space already uses.
 *
 * Two columns called "Done" and "done" are a board nobody can read, and the
 * dialog's own check is only as good as the list it was drawn with - a second
 * tab, or a call that never went through the dialog, gets past it. A space holds
 * a handful of statuses, so they are read whole and compared here rather than
 * in a query that could not trim.
 */
type StatusTx = Pick<typeof prisma, "$executeRaw" | "taskStatus">;

async function refuseTakenStatusName(
    tx: StatusTx,
    spaceId: string,
    name: string,
    exceptId?: string
): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`polaris.tasks.status-name:${spaceId}`}))`;
    const wanted = statusNameKey(name);
    const statuses = await tx.taskStatus.findMany({
        where: { spaceId },
        select: { id: true, name: true }
    });
    const own = exceptId ? statuses.find((status) => status.id === exceptId) : undefined;
    if (own && statusNameKey(own.name) === wanted) return;
    const taken = statuses.find(
        (status) => status.id !== exceptId && statusNameKey(status.name) === wanted
    );
    if (taken) throw new TaskRefusal("refusals.statusNameTaken", { name: taken.name });
}

/** Add a status to a space, and say which one it is: a status created from a
 *  task's own menu is meant to be put on that task straight away. */
export async function createStatus(
    spaceId: string,
    name: string,
    type: core.TaskStatusType,
    color: string
): Promise<string> {
    return prisma.$transaction(async (tx) => {
        await refuseTakenStatusName(tx, spaceId, name);
        const last = await tx.taskStatus.findFirst({
            where: { spaceId },
            orderBy: { order: "desc" },
            select: { order: true }
        });
        const status = await tx.taskStatus.create({
            data: { spaceId, name, type, color, order: (last?.order ?? 0) + core.ORDER_STEP },
            select: { id: true }
        });
        return status.id;
    });
}

/**
 * Every write below is keyed by the space as well as the row.
 *
 * The caller authorizes against a space it names, not against the row it is
 * about to change - so a write keyed on the row alone will happily edit a status,
 * tag or field belonging to a space the caller has no part in, as long as they
 * administer some space. Scoping the write is what closes that, and matching
 * nothing is refused rather than passed off as a successful no-op: a request
 * that names another space's row is not a request that already got what it
 * wanted.
 */
function notInSpace(what: string): Error {
    return new Error(`That ${what} is not in this space`);
}

export async function updateStatus(
    spaceId: string,
    statusId: string,
    input: { name: string; type: core.TaskStatusType; color: string }
): Promise<void> {
    const count = await prisma.$transaction(async (tx) => {
        await refuseTakenStatusName(tx, spaceId, input.name, statusId);
        const result = await tx.taskStatus.updateMany({
            where: { id: statusId, spaceId },
            data: input
        });
        return result.count;
    });
    if (count === 0) throw notInSpace("status");
}

/**
 * Delete a status, moving whatever held it onto another one. A status cannot
 * simply vanish: the tasks on it would be left with no column to appear in, and
 * a board that silently drops work is worse than one that refuses the delete.
 */
/**
 * What becomes of the work on a column being removed.
 *
 * Three answers, because there are three, and the screen asks rather than
 * choosing: move it somewhere else, archive it, or delete it with the column.
 * The last one is what somebody clearing out a column of noise means, and it is
 * the one nothing else in Polaris will do for them - so it exists, and it is
 * spelled out on the button with the count on it.
 */
export type ColumnWorkFate =
    { kind: "move"; replacementId: string } | { kind: "archive" } | { kind: "delete" };

/**
 * Remove a column, and do the named thing with what was on it.
 *
 * Archiving is offered because a column of finished work is usually not noise:
 * the tasks keep existing, off the board, exactly as an archived task does
 * anywhere else. They have to land on a status either way - a task without one
 * is a task no screen can draw - so they are moved to whichever column is left
 * and archived there.
 */
export async function deleteStatus(
    spaceId: string,
    statusId: string,
    fate: ColumnWorkFate
): Promise<void> {
    const replacementId = fate.kind === "move" ? fate.replacementId : null;
    if (replacementId && statusId === replacementId) {
        throw new TaskRefusal("refusals.pickOtherStatus");
    }
    // Both ends are checked, not just the one being removed: a replacement from
    // another space would move this space's work onto a column nobody here can
    // see, and would do it under an authorization that never mentioned it.
    const [status, replacement, remaining] = await Promise.all([
        prisma.taskStatus.findFirst({ where: { id: statusId, spaceId }, select: { id: true } }),
        replacementId
            ? prisma.taskStatus.findFirst({
                  where: { id: replacementId, spaceId },
                  select: { id: true }
              })
            : Promise.resolve(null),
        prisma.taskStatus.count({ where: { spaceId } })
    ]);
    if (!status) throw notInSpace("status");
    if (replacementId && !replacement) throw notInSpace("status");
    if (remaining <= 1) throw new TaskRefusal("refusals.spaceNeedsStatus");

    if (fate.kind === "delete") {
        const tasks = await prisma.task.findMany({
            where: { statusId, spaceId },
            select: { id: true }
        });
        await prisma.$transaction([
            prisma.task.deleteMany({ where: { statusId, spaceId } }),
            prisma.taskStatus.deleteMany({ where: { id: statusId, spaceId } })
        ]);
        await forgetSubject(
            "task.task",
            tasks.map((task) => task.id)
        );
        return;
    }

    if (fate.kind === "archive") {
        // Somewhere to stand: a task carries a status, so archiving it still
        // means moving it off the column that is going. Whichever is left and
        // lowest in the order, which is where a board reads from.
        const landing = await prisma.taskStatus.findFirst({
            where: { spaceId, id: { not: statusId } },
            orderBy: { order: "asc" },
            select: { id: true }
        });
        if (!landing) throw new TaskRefusal("refusals.spaceNeedsStatus");
        await prisma.$transaction([
            prisma.task.updateMany({
                where: { statusId, spaceId },
                data: { statusId: landing.id, archived: true }
            }),
            prisma.taskStatus.deleteMany({ where: { id: statusId, spaceId } })
        ]);
        return;
    }

    await prisma.$transaction([
        prisma.task.updateMany({
            where: { statusId, spaceId },
            data: { statusId: replacementId! }
        }),
        prisma.taskStatus.deleteMany({ where: { id: statusId, spaceId } })
    ]);
}

/** Re-space a whole column set after a drag, in the order given. */
export async function reorderStatuses(spaceId: string, orderedIds: string[]): Promise<void> {
    const orders = core.rebalanceOrders(orderedIds.length);
    await prisma.$transaction(
        orderedIds.map((id, index) =>
            prisma.taskStatus.updateMany({ where: { id, spaceId }, data: { order: orders[index] } })
        )
    );
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

export interface TagView {
    readonly id: string;
    readonly name: string;
    readonly color: string;
}

export async function listTags(spaceId: string): Promise<TagView[]> {
    return prisma.taskTag.findMany({
        where: { spaceId },
        orderBy: { name: "asc" },
        select: { id: true, name: true, color: true }
    });
}

/** Returns the whole tag, not just its id: it is created where it is about to be
 *  used, and the screen that asked has to be able to draw it - with its name and
 *  color - before the space's own list has been read again. */
export async function createTag(spaceId: string, name: string, color: string): Promise<TagView> {
    const existing = await prisma.taskTag.findUnique({
        where: { spaceId_name: { spaceId, name } },
        select: { id: true, name: true, color: true }
    });
    if (existing) return existing;
    return prisma.taskTag.create({
        data: { spaceId, name, color },
        select: { id: true, name: true, color: true }
    });
}

export async function updateTag(
    spaceId: string,
    tagId: string,
    name: string,
    color: string
): Promise<void> {
    const { count } = await prisma.taskTag.updateMany({
        where: { id: tagId, spaceId },
        data: { name, color }
    });
    if (count === 0) throw notInSpace("tag");
}

export async function deleteTag(spaceId: string, tagId: string): Promise<void> {
    const { count } = await prisma.taskTag.deleteMany({ where: { id: tagId, spaceId } });
    if (count === 0) throw notInSpace("tag");
}

// ---------------------------------------------------------------------------
// Custom fields
// ---------------------------------------------------------------------------

export interface CustomFieldView {
    readonly id: string;
    readonly name: string;
    readonly type: core.CustomFieldType;
    readonly config: core.CustomFieldConfig;
    readonly required: boolean;
    readonly showOnCard: boolean;
}

/** Read a stored field config, falling back to empty so a corrupt row still
 *  renders as a plain field instead of erroring the page. */
function readConfig(raw: string): core.CustomFieldConfig {
    try {
        const parsed = core.customFieldConfigSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : {};
    } catch {
        return {};
    }
}

export async function listCustomFields(spaceId: string): Promise<CustomFieldView[]> {
    const fields = await prisma.taskCustomField.findMany({
        where: { spaceId },
        orderBy: [{ order: "asc" }, { createdAt: "asc" }]
    });
    return fields.map((field) => ({
        id: field.id,
        name: field.name,
        type: field.type as core.CustomFieldType,
        config: readConfig(field.config),
        required: field.required,
        showOnCard: field.showOnCard
    }));
}

export async function createCustomField(input: core.CustomFieldInput): Promise<void> {
    const last = await prisma.taskCustomField.findFirst({
        where: { spaceId: input.spaceId },
        orderBy: { order: "desc" },
        select: { order: true }
    });
    await prisma.taskCustomField.create({
        data: {
            spaceId: input.spaceId,
            name: input.name,
            type: input.type,
            config: JSON.stringify(input.config),
            required: input.required,
            showOnCard: input.showOnCard,
            order: (last?.order ?? 0) + core.ORDER_STEP
        }
    });
}

export async function updateCustomField(
    spaceId: string,
    fieldId: string,
    input: Omit<core.CustomFieldInput, "spaceId">
): Promise<void> {
    const { count } = await prisma.taskCustomField.updateMany({
        where: { id: fieldId, spaceId },
        data: {
            name: input.name,
            type: input.type,
            config: JSON.stringify(input.config),
            required: input.required,
            showOnCard: input.showOnCard
        }
    });
    if (count === 0) throw notInSpace("field");
}

export async function deleteCustomField(spaceId: string, fieldId: string): Promise<void> {
    const { count } = await prisma.taskCustomField.deleteMany({ where: { id: fieldId, spaceId } });
    if (count === 0) throw notInSpace("field");
}
