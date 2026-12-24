/**
 * An installed app, game servers included. It sits on an organization's shelf
 * (orgId) or on its owner's.
 *
 * The install keeps its owner: its container, variables and volumes are bound to
 * that person's own Deploy environment and server, so the app can change shelf
 * (own account <-> organization <-> organization) but cannot be handed to a
 * different person.
 */

import { prisma } from "@polaris/db";
import type { TransferAdapter } from "../adapter";
import { destinationOrgId, holdsGlobally, holdsInOrg } from "../helpers";

const MANAGE = "deploy.manage";
const MOVES = [{ key: "installs", count: 1 }] as const;

export const installedAppAdapter: TransferAdapter = {
    kind: "app",
    createPermission: MANAGE,

    async load(id, db = prisma) {
        const row = await db.installedApp.findUnique({ where: { id }, select: { id: true, name: true, orgId: true, ownerId: true, status: true } });
        if (!row || row.status === "removed") return null;
        return { id: row.id, name: row.name, orgId: row.orgId, userId: row.orgId ? null : row.ownerId };
    },

    async authorizeSource(actor, subject) {
        if (!(await holdsGlobally(actor, MANAGE))) return false;
        const row = await prisma.installedApp.findUnique({ where: { id: subject.id }, select: { ownerId: true } });
        if (!row) return false;
        if (row.ownerId === actor.id || actor.isAdmin) return true;
        return subject.orgId !== null && (await holdsInOrg(actor, subject.orgId, MANAGE));
    },

    async authorizeDestination(actor, destination) {
        if (!(await holdsGlobally(actor, MANAGE))) return false;
        if (destination.type === "org") return holdsInOrg(actor, destination.orgId, MANAGE);
        return destination.userId === actor.id;
    },

    async refuses(subject, destination) {
        if (destination.type !== "user") return null;
        const row = await prisma.installedApp.findUnique({ where: { id: subject.id }, select: { ownerId: true } });
        return row?.ownerId === destination.userId ? null : "unsupported";
    },

    clash: async () => null,

    preview: async () => ({ moves: MOVES, drops: [] }),

    async move(db, subject, destination, newName) {
        await db.installedApp.update({
            where: { id: subject.id },
            data: { orgId: destinationOrgId(destination), ...(newName ? { name: newName } : {}) }
        });
        return { moves: MOVES, drops: [] };
    }
};
