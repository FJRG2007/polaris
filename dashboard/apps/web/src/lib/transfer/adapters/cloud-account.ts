/**
 * A cloud provider account and the servers Polaris created through it. It sits
 * on an organization's shelf (organizationId) or on the shelf of the person who
 * connected it.
 *
 * The connector stays the owner: the machines it made are enrolled as servers
 * under that person, with their own Deploy targets and groups, so the account
 * changes shelf (own account <-> organization <-> organization) but is not handed
 * to a different person.
 */

import { lines } from "../kinds";
import { prisma } from "@polaris/db";
import type { TransferAdapter } from "../adapter";
import { destinationOrgId, holdsInOrg } from "../helpers";

/** What connecting a provider account for an organization takes (settings.manage). */
const MANAGE = "settings.manage";

export const cloudAccountAdapter: TransferAdapter = {
    kind: "cloud",
    createPermission: MANAGE,

    async load(id, db = prisma) {
        const row = await db.cloudAccount.findUnique({ where: { id }, select: { id: true, name: true, organizationId: true, ownerId: true } });
        if (!row) return null;
        return { id: row.id, name: row.name, orgId: row.organizationId, userId: row.organizationId ? null : row.ownerId };
    },

    async authorizeSource(actor, subject) {
        const row = await prisma.cloudAccount.findUnique({ where: { id: subject.id }, select: { ownerId: true } });
        if (!row) return false;
        if (row.ownerId === actor.id || actor.isAdmin) return true;
        return subject.orgId !== null && (await holdsInOrg(actor, subject.orgId, MANAGE));
    },

    async authorizeDestination(actor, destination) {
        if (destination.type === "org") return holdsInOrg(actor, destination.orgId, MANAGE);
        return destination.userId === actor.id;
    },

    async refuses(subject, destination) {
        if (destination.type !== "user") return null;
        const row = await prisma.cloudAccount.findUnique({ where: { id: subject.id }, select: { ownerId: true } });
        return row?.ownerId === destination.userId ? null : "unsupported";
    },

    clash: async () => null,

    async preview(db, subject) {
        const servers = await db.cloudServer.count({ where: { accountId: subject.id, destroyedAt: null } });
        return { moves: lines([{ key: "accounts", count: 1 }, { key: "cloudServers", count: servers }]), drops: [] };
    },

    async move(db, subject, destination, newName) {
        const impact = await this.preview(db, subject, destination);
        await db.cloudAccount.update({
            where: { id: subject.id },
            data: { organizationId: destinationOrgId(destination), ...(newName ? { name: newName } : {}) }
        });
        return impact;
    }
};
