/**
 * A remote computer. It belongs to the organization whose shelf it was added on,
 * or (orgId null) to the account that created it.
 *
 * Travels with it: the connection history and the saved sign-ins of people who
 * can still reach it. Stays behind: sign-ins of people who cannot, ways in
 * (network paths) that belong to the old owner, a power link to the old owner's
 * cloud account, and shares to the old organization's teams and roles.
 */

import { prisma } from "@polaris/db";
import { lines, type TransferDestination, type TransferImpact } from "../kinds";
import type { TransferAdapter, TransferSubject, Tx } from "../adapter";
import {
    countOrgShares,
    destinationOrgId,
    dropOrgShares,
    holdsGlobally,
    holdsInOrg,
    restampShares
} from "../helpers";

const MANAGE = "remote-desktops.manage";
const SHARE_SUBJECT = "remote-desktops.computer";

type PathRef = { scope: string; ownerId: string | null; orgId: string | null };

/** The members of an organization, owner included: who can still reach its computers. */
async function rosterIds(db: Tx, orgId: string): Promise<string[]> {
    const org = await db.organization.findUnique({
        where: { id: orgId },
        select: { ownerId: true, members: { select: { userId: true } } }
    });
    return org ? [org.ownerId, ...org.members.map((member) => member.userId)] : [];
}

/** Sign-ins that stop making sense: everybody's but the new owner's, or everybody off the new roster. */
async function strandedLogins(db: Tx, id: string, destination: TransferDestination) {
    if (destination.type === "user") return { computerId: id, userId: { not: destination.userId } };
    return { computerId: id, userId: { notIn: await rosterIds(db, destination.orgId) } };
}

/** Whether a network path is still usable at the destination: the instance's, or its own. */
function pathBelongsAt(path: PathRef, destination: TransferDestination): boolean {
    if (path.scope === "instance") return true;
    if (destination.type === "user")
        return path.scope === "personal" && path.ownerId === destination.userId;
    return path.scope === "organization" && path.orgId === destination.orgId;
}

async function strandedRoutes(
    db: Tx,
    id: string,
    destination: TransferDestination
): Promise<string[]> {
    const routes = await db.remoteComputerRoute.findMany({
        where: { computerId: id },
        select: { userId: true, path: { select: { scope: true, ownerId: true, orgId: true } } }
    });
    return routes
        .filter((route) => !pathBelongsAt(route.path, destination))
        .map((route) => route.userId);
}

/** What moving one computer carries and drops, counted without changing anything. */
async function previewComputer(
    db: Tx,
    subject: TransferSubject,
    destination: TransferDestination
): Promise<TransferImpact> {
    const computer = await db.remoteComputer.findUnique({
        where: { id: subject.id },
        select: {
            path: { select: { scope: true, ownerId: true, orgId: true } },
            power: { select: { id: true } }
        }
    });
    const [sessions, logins, droppedLogins, droppedRoutes, shares] = await Promise.all([
        db.remoteDesktopSession.count({ where: { computerId: subject.id } }),
        db.remoteSavedLogin.count({ where: { computerId: subject.id } }),
        db.remoteSavedLogin.count({ where: await strandedLogins(db, subject.id, destination) }),
        strandedRoutes(db, subject.id, destination),
        countOrgShares(db, SHARE_SUBJECT, subject.id)
    ]);
    const changesOrg = subject.orgId !== destinationOrgId(destination);
    return {
        moves: lines([
            { key: "sessions", count: sessions },
            { key: "savedLogins", count: logins - droppedLogins }
        ]),
        drops: lines([
            { key: "savedLogins", count: droppedLogins },
            { key: "routes", count: droppedRoutes.length },
            {
                key: "paths",
                count: computer?.path && !pathBelongsAt(computer.path, destination) ? 1 : 0
            },
            { key: "powerLinks", count: computer?.power ? 1 : 0 },
            { key: "shares", count: changesOrg ? shares : 0 }
        ])
    };
}

/**
 * The move of one computer. `keepGroup` is for a computer moving inside its
 * group (the group moves too); alone, it leaves its group behind, since groups
 * belong to a shelf.
 */
export async function moveComputer(
    db: Tx,
    subject: TransferSubject,
    destination: TransferDestination,
    newName: string | null,
    keepGroup: boolean
): Promise<TransferImpact> {
    const impact = await previewComputer(db, subject, destination);
    const orgId = destinationOrgId(destination);
    const computer = await db.remoteComputer.findUnique({
        where: { id: subject.id },
        select: { path: { select: { scope: true, ownerId: true, orgId: true } } }
    });
    const droppedRoutes = await strandedRoutes(db, subject.id, destination);
    await db.remoteSavedLogin.deleteMany({
        where: await strandedLogins(db, subject.id, destination)
    });
    if (droppedRoutes.length > 0)
        await db.remoteComputerRoute.deleteMany({
            where: { computerId: subject.id, userId: { in: droppedRoutes } }
        });
    // The cloud account behind a power link belongs to whoever connected it.
    await db.remoteComputerPower.deleteMany({ where: { computerId: subject.id } });
    if (subject.orgId !== orgId) {
        await dropOrgShares(db, SHARE_SUBJECT, subject.id);
        await restampShares(db, SHARE_SUBJECT, subject.id, orgId);
    }
    await db.remoteDesktopSession.updateMany({
        where: { computerId: subject.id },
        data: { orgId }
    });
    const keepPath = computer?.path ? pathBelongsAt(computer.path, destination) : true;
    await db.remoteComputer.update({
        where: { id: subject.id },
        data: {
            orgId,
            ...(destination.type === "user" ? { createdById: destination.userId } : {}),
            ...(newName ? { name: newName } : {}),
            ...(keepPath ? {} : { pathId: null }),
            ...(keepGroup ? {} : { groupId: null })
        }
    });
    return impact;
}

/** The address a computer at the destination would clash with, or null. */
export async function computerClash(
    db: Tx,
    subject: TransferSubject,
    destination: TransferDestination
) {
    const row = await db.remoteComputer.findUnique({
        where: { id: subject.id },
        select: { host: true, port: true, username: true, protocol: true }
    });
    if (!row || row.protocol === "ssh" || row.host === "") return null;
    const twin = await db.remoteComputer.findFirst({
        where: {
            id: { not: subject.id },
            orgId: destinationOrgId(destination),
            host: row.host,
            port: row.port,
            username: row.username
        },
        select: { id: true }
    });
    return twin ? { kind: "address" as const, value: row.host } : null;
}

export const computerAdapter: TransferAdapter = {
    kind: "computer",
    createPermission: MANAGE,

    async load(id, db = prisma) {
        const row = await db.remoteComputer.findUnique({
            where: { id },
            select: { id: true, name: true, orgId: true, createdById: true }
        });
        if (!row) return null;
        return {
            id: row.id,
            name: row.name,
            orgId: row.orgId,
            userId: row.orgId ? null : row.createdById
        };
    },

    async authorizeSource(actor, subject) {
        if (!(await holdsGlobally(actor, MANAGE))) return false;
        if (subject.orgId) return holdsInOrg(actor, subject.orgId, MANAGE);
        return actor.isAdmin || subject.userId === actor.id;
    },

    async authorizeDestination(actor, destination) {
        if (!(await holdsGlobally(actor, MANAGE))) return false;
        if (destination.type === "org") return holdsInOrg(actor, destination.orgId, MANAGE);
        return destination.userId === actor.id;
    },

    clash: (db, subject, destination) => computerClash(db, subject, destination),

    preview: (db, subject, destination) => previewComputer(db, subject, destination),

    move: (db, subject, destination, newName) =>
        moveComputer(db, subject, destination, newName, false)
};

export type { TransferSubject };
