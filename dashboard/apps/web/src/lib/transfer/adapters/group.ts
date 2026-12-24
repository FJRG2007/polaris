/**
 * A group of remote computers. It belongs to the shelf it was made on, as its
 * computers do. A top-level group moves with everything in it: the groups inside
 * it and every computer, each carried exactly as a computer moved on its own
 * (see `computer.ts`: what travels and what is left behind is reported per
 * computer and summed). An inner group cannot move on its own; its parent does.
 *
 * Refused when the group holds more computers than one transaction should
 * (`MAX_GROUP_TRANSFER`), and when any of its computers' addresses is already
 * at the destination.
 */

import { prisma } from "@polaris/db";
import { destinationOrgId, sumImpacts } from "../helpers";
import type { TransferAdapter, TransferSubject, Tx } from "../adapter";
import { computerAdapter, computerClash, moveComputer } from "./computer";
import { lines, MAX_GROUP_TRANSFER, type TransferImpact } from "../kinds";

const MANAGE = "remote-desktops.manage";

interface Member {
    readonly id: string;
    readonly name: string;
    readonly orgId: string | null;
    readonly userId: string | null;
}

/** The group and the groups inside it. */
async function treeIds(db: Tx, id: string): Promise<string[]> {
    const inner = await db.remoteComputerGroup.findMany({ where: { parentId: id }, select: { id: true } });
    return [id, ...inner.map((one) => one.id)];
}

/** The computers filed anywhere in the tree, as the computer adapter reads them. */
async function members(db: Tx, ids: readonly string[], take: number): Promise<Member[]> {
    const rows = await db.remoteComputer.findMany({
        where: { groupId: { in: [...ids] } },
        select: { id: true, name: true, orgId: true, createdById: true, groupId: true },
        orderBy: { id: "asc" },
        take
    });
    return rows.map((row) => ({ id: row.id, name: row.name, orgId: row.orgId, userId: row.orgId ? null : row.createdById }));
}

export const groupAdapter: TransferAdapter = {
    kind: "group",
    createPermission: MANAGE,

    async refuses(subject) {
        const row = await prisma.remoteComputerGroup.findUnique({ where: { id: subject.id }, select: { parentId: true } });
        // An inner group goes with the group it is in.
        if (row?.parentId) return "unsupported";
        const ids = await treeIds(prisma, subject.id);
        const held = await prisma.remoteComputer.count({ where: { groupId: { in: ids } } });
        return held > MAX_GROUP_TRANSFER ? "tooMany" : null;
    },

    async load(id, db = prisma) {
        const row = await db.remoteComputerGroup.findUnique({ where: { id }, select: { id: true, name: true, orgId: true, createdById: true } });
        if (!row) return null;
        return { id: row.id, name: row.name, orgId: row.orgId, userId: row.orgId ? null : row.createdById };
    },

    // Letting a group go, and holding one, is what it is for its computers.
    authorizeSource: (actor, subject) => computerAdapter.authorizeSource(actor, subject),
    authorizeDestination: (actor, destination) => computerAdapter.authorizeDestination(actor, destination),

    async clash(db, subject, destination, newName) {
        const name = (newName ?? subject.name).trim();
        const twin = await db.remoteComputerGroup.findFirst({
            where: { id: { not: subject.id }, orgId: destinationOrgId(destination), parentId: null, name: { equals: name, mode: "insensitive" } },
            select: { id: true }
        });
        if (twin) return { kind: "name", value: name };
        const ids = await treeIds(db, subject.id);
        for (const member of await members(db, ids, MAX_GROUP_TRANSFER)) {
            const clash = await computerClash(db, member, destination);
            if (clash) return clash;
        }
        return null;
    },

    async preview(db, subject, destination) {
        const ids = await treeIds(db, subject.id);
        const found = await members(db, ids, MAX_GROUP_TRANSFER);
        const each = await Promise.all(found.map((member) => computerAdapter.preview(db, member, destination)));
        const total = sumImpacts(each);
        return {
            moves: lines([{ key: "computers", count: found.length }, { key: "subgroups", count: ids.length - 1 }, ...total.moves]),
            drops: lines(total.drops)
        };
    },

    async move(db, subject, destination, newName) {
        const ids = await treeIds(db, subject.id);
        const found = await members(db, ids, MAX_GROUP_TRANSFER + 1);
        if (found.length > MAX_GROUP_TRANSFER) throw new Error("group too large to move");
        const each: TransferImpact[] = [];
        // They stay filed in the group they are in: it moves with them.
        for (const member of found) each.push(await moveComputer(db, member, destination, null, true));
        const total = sumImpacts(each);
        const orgId = destinationOrgId(destination);
        await db.remoteComputerGroup.updateMany({
            where: { id: { in: ids } },
            data: { orgId, ...(destination.type === "user" ? { createdById: destination.userId } : {}) }
        });
        if (newName) await db.remoteComputerGroup.update({ where: { id: subject.id }, data: { name: newName } });
        return {
            moves: lines([{ key: "computers", count: found.length }, { key: "subgroups", count: ids.length - 1 }, ...total.moves]),
            drops: lines(total.drops)
        };
    }
};

export type { TransferSubject };
