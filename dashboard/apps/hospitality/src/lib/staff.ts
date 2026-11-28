/**
 * The venue's managers who can approve a step on a shared device with their
 * PIN. Only the PIN's scrypt hash is stored; a removed manager is kept
 * inactive so the audit trail still names them.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { hashLinkPassword } from "@polaris/core/link-password";
import { audit, type Actor } from "./audit";
import type { ManagerInput } from "../model/order-schemas";

export interface ManagerView {
    readonly id: string;
    readonly name: string;
}

export async function readManagers(venueId: string): Promise<ManagerView[]> {
    return prisma.hospitalityStaff.findMany({
        where: { venueId, active: true, role: "manager", pinHash: { not: null } },
        orderBy: { createdAt: "asc" },
        select: { id: true, name: true },
        take: 50
    });
}

export async function addManager(input: ManagerInput, actor: Actor): Promise<string> {
    const pinHash = await hashLinkPassword(input.pin);
    return prisma.$transaction(async (tx) => {
        const made = await tx.hospitalityStaff.create({ data: { venueId: input.venueId, name: input.name, role: "manager", pinHash }, select: { id: true } });
        await audit(tx, actor, { venueId: input.venueId, subjectId: made.id, kind: "manager.add", payload: { name: input.name } });
        return made.id;
    });
}

export async function removeManager(venueId: string, id: string, actor: Actor): Promise<void> {
    await prisma.$transaction(async (tx) => {
        const done = await tx.hospitalityStaff.updateMany({ where: { id, venueId, role: "manager", active: true }, data: { active: false } });
        if (done.count > 0) await audit(tx, actor, { venueId, subjectId: id, kind: "manager.remove" });
    });
}
