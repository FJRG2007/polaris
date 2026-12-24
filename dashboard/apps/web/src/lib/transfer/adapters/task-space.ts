/**
 * A tasks space. It belongs to an organization (orgId) or to its owner.
 *
 * Travels with it: lists, tasks, docs, goals, views and every person added to it
 * by name. Stays behind: teams of the old organization and shares to its roles.
 * A person who hands over their own space stays on it as an admin, the way the
 * previous owner of a GitHub repository stays a collaborator.
 */

import { lines } from "../kinds";
import { prisma } from "@polaris/db";
import type { TransferAdapter } from "../adapter";
import {
    countOrgShares,
    destinationOrgId,
    dropOrgShares,
    holdsInOrg,
    restampShares
} from "../helpers";

const MANAGE = "spaces.manage";
const SHARE_SUBJECT = "task.space";

export const taskSpaceAdapter: TransferAdapter = {
    kind: "space",
    createPermission: MANAGE,

    async load(id, db = prisma) {
        const row = await db.taskSpace.findUnique({
            where: { id },
            select: { id: true, name: true, orgId: true, ownerId: true }
        });
        if (!row) return null;
        return {
            id: row.id,
            name: row.name,
            orgId: row.orgId,
            userId: row.orgId ? null : row.ownerId
        };
    },

    async authorizeSource(actor, subject) {
        if (actor.isAdmin) return true;
        if (subject.orgId) {
            const row = await prisma.taskSpace.findUnique({
                where: { id: subject.id },
                select: { ownerId: true }
            });
            return row?.ownerId === actor.id || (await holdsInOrg(actor, subject.orgId, MANAGE));
        }
        return subject.userId === actor.id;
    },

    async authorizeDestination(actor, destination) {
        if (destination.type === "org") return holdsInOrg(actor, destination.orgId, MANAGE);
        return destination.userId === actor.id;
    },

    // A space's prefix is global and travels with it; names are not unique.
    clash: async () => null,

    async preview(db, subject, destination) {
        const [lists, tasks, docs, teams, shares] = await Promise.all([
            db.taskList.count({ where: { spaceId: subject.id } }),
            db.task.count({ where: { spaceId: subject.id } }),
            db.taskDoc.count({ where: { spaceId: subject.id } }),
            db.taskSpaceTeam.count({ where: { spaceId: subject.id } }),
            countOrgShares(db, SHARE_SUBJECT, subject.id)
        ]);
        const changesOrg = subject.orgId !== destinationOrgId(destination);
        return {
            moves: lines([
                { key: "lists", count: lists },
                { key: "tasks", count: tasks },
                { key: "docs", count: docs }
            ]),
            drops: lines([
                { key: "teams", count: changesOrg ? teams : 0 },
                { key: "shares", count: changesOrg ? shares : 0 }
            ])
        };
    },

    async move(db, subject, destination, newName) {
        const impact = await this.preview(db, subject, destination);
        const orgId = destinationOrgId(destination);
        const space = await db.taskSpace.findUniqueOrThrow({
            where: { id: subject.id },
            select: { ownerId: true }
        });
        const ownerId = destination.type === "user" ? destination.userId : space.ownerId;
        if (subject.orgId !== orgId) {
            await db.taskSpaceTeam.deleteMany({ where: { spaceId: subject.id } });
            await dropOrgShares(db, SHARE_SUBJECT, subject.id);
            await restampShares(db, SHARE_SUBJECT, subject.id, orgId);
            // What was shared from inside it has the new owner too.
            await db.$executeRaw`UPDATE "AccessGrant" g SET "orgId" = ${orgId}::uuid FROM "Task" t WHERE g."subjectType" = 'task.task' AND g."subjectId" = t."id" AND t."spaceId" = ${subject.id}::uuid`;
            await db.$executeRaw`UPDATE "AccessGrant" g SET "orgId" = ${orgId}::uuid FROM "TaskFolder" f WHERE g."subjectType" = 'task.folder' AND g."subjectId" = f."id" AND f."spaceId" = ${subject.id}::uuid`;
        }
        if (subject.orgId === null && ownerId !== space.ownerId) {
            await db.taskSpaceMember.upsert({
                where: { spaceId_userId: { spaceId: subject.id, userId: space.ownerId } },
                create: { spaceId: subject.id, userId: space.ownerId, role: "admin" },
                update: { role: "admin" }
            });
        }
        // The new owner needs no separate membership row.
        await db.taskSpaceMember.deleteMany({ where: { spaceId: subject.id, userId: ownerId } });
        await db.taskSpace.update({
            where: { id: subject.id },
            data: { orgId, ownerId, ...(newName ? { name: newName } : {}) }
        });
        return impact;
    }
};
