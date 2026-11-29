/**
 * The venue's people with a PIN: a manager approves voids, refunds and
 * walk-outs and any discount; a cashier, waiter or bar PIN approves a
 * discount up to its role's cap. Only the PIN's scrypt hash is stored, and two
 * people never share a PIN, so the audit trail always names the right one. A
 * removed person is kept inactive so the trail still names them.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { HospitalityRefusal } from "./outcome";
import { audit, type Actor } from "./audit";
import { hashLinkPassword, verifyLinkPassword } from "@polaris/core/link-password";
import { PIN_ROLES, type PinRole } from "../model/discount-limits";
import type { ManagerInput } from "../model/order-schemas";

export interface ManagerView {
    readonly id: string;
    readonly name: string;
    readonly role: PinRole;
}

export async function readManagers(venueId: string): Promise<ManagerView[]> {
    const rows = await prisma.hospitalityStaff.findMany({
        where: { venueId, active: true, role: { in: [...PIN_ROLES] }, pinHash: { not: null } },
        orderBy: { createdAt: "asc" },
        select: { id: true, name: true, role: true },
        take: 100
    });
    return rows.map((r) => ({ ...r, role: r.role as PinRole }));
}

export async function addManager(input: ManagerInput, actor: Actor): Promise<string> {
    const others = await prisma.hospitalityStaff.findMany({
        where: { venueId: input.venueId, active: true, pinHash: { not: null } },
        select: { pinHash: true },
        take: 100
    });
    for (const o of others) if (o.pinHash && (await verifyLinkPassword(input.pin, o.pinHash))) throw new HospitalityRefusal("managers.pinTaken");
    const pinHash = await hashLinkPassword(input.pin);
    return prisma.$transaction(async (tx) => {
        const made = await tx.hospitalityStaff.create({ data: { venueId: input.venueId, name: input.name, role: input.role, pinHash }, select: { id: true } });
        await audit(tx, actor, { venueId: input.venueId, subjectId: made.id, kind: "manager.add", payload: { name: input.name, role: input.role } });
        return made.id;
    });
}

export async function removeManager(venueId: string, id: string, actor: Actor): Promise<void> {
    await prisma.$transaction(async (tx) => {
        const done = await tx.hospitalityStaff.updateMany({ where: { id, venueId, active: true, pinHash: { not: null } }, data: { active: false } });
        if (done.count > 0) await audit(tx, actor, { venueId, subjectId: id, kind: "manager.remove" });
    });
}
