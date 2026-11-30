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
import type { ManagerInput, StaffInput } from "../model/order-schemas";
import { asksPin, asksWho, readStaffMode, type StaffMode, type TakeOverInput } from "../model/staff-mode";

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

const WINDOW_MS = 10 * 60_000;
const MAX_FAILURES = 5;

/** The people who serve (everyone but the kitchen), for the venue settings and a shared device's picker. */
export interface ServerView {
    readonly id: string;
    readonly name: string;
    readonly color: string;
    readonly role: string;
    readonly hasPin: boolean;
}

export async function readServers(venueId: string): Promise<ServerView[]> {
    const rows = await prisma.hospitalityStaff.findMany({
        where: { venueId, active: true, role: { not: "kitchen" } },
        orderBy: { name: "asc" },
        select: { id: true, name: true, color: true, role: true, pinHash: true },
        take: 200
    });
    return rows.map(({ pinHash, ...r }) => ({ ...r, hasPin: pinHash !== null }));
}

/** A person who serves, with or without a PIN; a PIN is never shared with anyone else at the venue. */
export async function addServer(input: StaffInput, actor: Actor): Promise<string> {
    if (input.pin === undefined) {
        return prisma.$transaction(async (tx) => {
            const made = await tx.hospitalityStaff.create({ data: { venueId: input.venueId, name: input.name, role: input.role }, select: { id: true } });
            await audit(tx, actor, { venueId: input.venueId, subjectId: made.id, kind: "staff.add", payload: { name: input.name, role: input.role } });
            return made.id;
        });
    }
    return addManager({ venueId: input.venueId, name: input.name, role: input.role, pin: input.pin }, actor);
}

export async function removeServer(venueId: string, id: string, actor: Actor): Promise<void> {
    await prisma.$transaction(async (tx) => {
        const done = await tx.hospitalityStaff.updateMany({ where: { id, venueId, active: true }, data: { active: false } });
        if (done.count === 0) return;
        // Nobody keeps serving on a device under a name that left.
        await tx.hospitalityDevice.updateMany({ where: { venueId, staffId: id }, data: { staffId: null, staffSince: null } });
        await audit(tx, actor, { venueId, subjectId: id, kind: "staff.remove" });
    });
}

/**
 * A person's own PIN, typed on a shared device or the dashboard. Wrong PINs
 * count with the approval guesses of the same device or person, five in ten
 * minutes, so a short PIN cannot be found by trying. Also the time clock's.
 */
export async function checkStaffPin(actor: Actor, venueId: string, pinHash: string, pin: string | undefined): Promise<void> {
    const failures = await prisma.hospitalityAuditEvent.count({
        where: { venueId, kind: "approval.fail", at: { gte: new Date(Date.now() - WINDOW_MS) }, payload: { path: ["by"], equals: actor.id } }
    });
    if (failures >= MAX_FAILURES) throw new HospitalityRefusal("approval.locked");
    if (!pin || !(await verifyLinkPassword(pin, pinHash))) {
        await audit(prisma, actor, { venueId, kind: "approval.fail", payload: { by: actor.id } });
        throw new HospitalityRefusal("staff.wrongPin");
    }
}

/** What a shared device shows before service: the venue's mode, its people and who is on it now. */
export interface OnDutyView {
    readonly mode: StaffMode;
    readonly staff: ServerView[];
    readonly current: string | null;
}

export async function readOnDuty(actor: Actor): Promise<OnDutyView> {
    if (!actor.device || !actor.venueId) return { mode: "none", staff: [], current: null };
    const venue = await prisma.hospitalityVenue.findUnique({ where: { id: actor.venueId }, select: { staffMode: true } });
    const mode = readStaffMode(venue?.staffMode);
    if (!asksWho(mode)) return { mode, staff: [], current: null };
    return { mode, staff: await readServers(actor.venueId), current: actor.staffId ?? null };
}

/**
 * Puts a person on this device. Their PIN is asked when the mode says so; wrong
 * PINs count with the approval guesses of the same device, five in ten minutes.
 */
export async function takeOver(input: TakeOverInput, actor: Actor): Promise<{ name: string }> {
    if (!actor.device || !actor.venueId) throw new HospitalityRefusal("staff.deviceOnly");
    const venueId = actor.venueId;
    const venue = await prisma.hospitalityVenue.findUnique({ where: { id: venueId }, select: { staffMode: true } });
    const mode = readStaffMode(venue?.staffMode);
    if (!asksWho(mode)) throw new HospitalityRefusal("staff.off");
    const person = await prisma.hospitalityStaff.findFirst({
        where: { id: input.staffId, venueId, active: true, role: { not: "kitchen" } },
        select: { id: true, name: true, pinHash: true }
    });
    if (!person) throw new HospitalityRefusal("staff.gone");
    if (asksPin(mode, person.pinHash !== null)) {
        if (!person.pinHash) throw new HospitalityRefusal("staff.noPin", { name: person.name });
        await checkStaffPin(actor, venueId, person.pinHash, input.pin);
    }
    await prisma.$transaction(async (tx) => {
        await tx.hospitalityDevice.update({ where: { id: actor.id }, data: { staffId: person.id, staffSince: new Date() } });
        await audit(tx, actor, { venueId, subjectId: person.id, kind: "staff.onDuty", payload: { name: person.name } });
    });
    return { name: person.name };
}

/** The device serves under its own name again until someone takes over. */
export async function goOffDuty(actor: Actor): Promise<void> {
    if (!actor.device) return;
    await prisma.hospitalityDevice.updateMany({ where: { id: actor.id, staffId: { not: null } }, data: { staffId: null, staffSince: null } });
}
