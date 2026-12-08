/**
 * The venue's people with a PIN: a manager approves voids, refunds and
 * walk-outs and any discount; a cashier, waiter or bar PIN approves a
 * discount up to its role's cap. Only the PIN's scrypt hash is stored, and two
 * people never share a PIN, so the audit trail always names the right one. A
 * removed person is kept inactive so the trail still names them.
 *
 * Server-only.
 */

import { otherVenues, worksAt, type StaffVenuesInput } from "../model/staff-venues";
import { prisma } from "@polaris/db";
import { HospitalityRefusal } from "./outcome";
import { audit, type Actor } from "./audit";
import { hashLinkPassword, verifyLinkPassword } from "@polaris/core/link-password";
import { PIN_ROLES, type PinRole } from "../model/discount-limits";
import type { ManagerInput, StaffEditInput, StaffInput } from "../model/order-schemas";
import { DEFAULT_STAFF_IDLE_SECONDS, asksPin, asksWho, readIdleSeconds, readStaffMode, type StaffGateInput, type StaffMode, type TakeOverInput } from "../model/staff-mode";

export interface ManagerView {
    readonly id: string;
    readonly name: string;
    readonly role: PinRole;
}

export async function readManagers(venueId: string): Promise<ManagerView[]> {
    const rows = await prisma.hospitalityStaff.findMany({
        where: { ...worksAt(venueId), active: true, role: { in: [...PIN_ROLES] }, pinHash: { not: null } },
        orderBy: { createdAt: "asc" },
        select: { id: true, name: true, role: true },
        take: 100
    });
    return rows.map((r) => ({ ...r, role: r.role as PinRole }));
}

/** Refused when anyone else active at the venue already has this PIN: the trail must name one person. */
async function refuseTakenPin(venueId: string, pin: string, except: string | null): Promise<void> {
    const others = await prisma.hospitalityStaff.findMany({
        where: { ...worksAt(venueId), active: true, pinHash: { not: null }, ...(except ? { NOT: { id: except } } : {}) },
        select: { pinHash: true },
        take: 200
    });
    for (const o of others) if (o.pinHash && (await verifyLinkPassword(pin, o.pinHash))) throw new HospitalityRefusal("managers.pinTaken");
}

export async function addManager(input: ManagerInput, actor: Actor): Promise<string> {
    await refuseTakenPin(input.venueId, input.pin, null);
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
    /** Their own venue: a person of another venue who also works here is edited there. */
    readonly homeVenueId?: string;
    /** The other venues they also work at. */
    readonly alsoVenueIds?: string[];
}

export async function readServers(venueId: string): Promise<ServerView[]> {
    const rows = await prisma.hospitalityStaff.findMany({
        where: { ...worksAt(venueId), active: true, role: { not: "kitchen" } },
        orderBy: { name: "asc" },
        select: { id: true, name: true, color: true, role: true, pinHash: true, venueId: true, alsoVenueIds: true },
        take: 200
    });
    return rows.map(({ pinHash, venueId: homeVenueId, ...r }) => ({ ...r, homeVenueId, hasPin: pinHash !== null }));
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

/**
 * Changes someone on the staff: name, role and, when typed, a new PIN (checked
 * against everyone else's) or no PIN at all. The PIN itself never reaches the
 * trail, only that it changed.
 */
export async function editStaff(input: StaffEditInput, actor: Actor): Promise<void> {
    const person = await prisma.hospitalityStaff.findFirst({ where: { id: input.id, venueId: input.venueId, active: true }, select: { id: true, name: true, role: true, alsoVenueIds: true } });
    if (!person) throw new HospitalityRefusal("staff.gone");
    // A new PIN is no one else's at any venue they work at.
    if (input.pin !== undefined) for (const venueId of [input.venueId, ...person.alsoVenueIds]) await refuseTakenPin(venueId, input.pin, person.id);
    const pinHash = input.pin !== undefined ? await hashLinkPassword(input.pin) : input.clearPin ? null : undefined;
    await prisma.$transaction(async (tx) => {
        await tx.hospitalityStaff.update({ where: { id: person.id }, data: { name: input.name, role: input.role, ...(pinHash !== undefined ? { pinHash } : {}) } });
        await audit(tx, actor, {
            venueId: input.venueId,
            subjectId: person.id,
            kind: "staff.edit",
            payload: { before: { name: person.name, role: person.role }, after: { name: input.name, role: input.role }, pin: input.pin !== undefined ? "changed" : input.clearPin ? "removed" : "kept" }
        });
    });
}

export async function removeServer(venueId: string, id: string, actor: Actor): Promise<void> {
    // A person of another venue who also worked here stops working here; their own venue keeps them.
    const guest = await prisma.hospitalityStaff.findFirst({ where: { id, alsoVenueIds: { has: venueId }, NOT: { venueId } }, select: { alsoVenueIds: true } });
    if (guest) {
        await prisma.$transaction(async (tx) => {
            await tx.hospitalityStaff.update({ where: { id }, data: { alsoVenueIds: guest.alsoVenueIds.filter((v) => v !== venueId) } });
            await tx.hospitalityDevice.updateMany({ where: { venueId, staffId: id }, data: { staffId: null, staffSince: null } });
            await audit(tx, actor, { venueId, subjectId: id, kind: "staff.leaveVenue" });
        });
        return;
    }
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
    /** Seconds untouched before a tap or pin device gives its person up; 0 never. */
    readonly idleSeconds: number;
    /** Whether a tap or pin device asks who is next after each send. */
    readonly askAfterSend: boolean;
}

/** When a shared device gives its person up, as the venue set it, read total. */
export interface StaffGateView {
    readonly idleSeconds: number;
    readonly askAfterSend: boolean;
}

export const DEFAULT_STAFF_GATE: StaffGateView = { idleSeconds: DEFAULT_STAFF_IDLE_SECONDS, askAfterSend: false };

function gateOf(venue: { staffIdleSeconds: number | null; staffAskAfterSend: boolean } | null): StaffGateView {
    return venue ? { idleSeconds: readIdleSeconds(venue.staffIdleSeconds), askAfterSend: venue.staffAskAfterSend === true } : DEFAULT_STAFF_GATE;
}

export async function readStaffGate(venueId: string): Promise<StaffGateView> {
    return gateOf(await prisma.hospitalityVenue.findUnique({ where: { id: venueId }, select: { staffIdleSeconds: true, staffAskAfterSend: true } }));
}

export async function readOnDuty(actor: Actor): Promise<OnDutyView> {
    if (!actor.device || !actor.venueId) return { mode: "none", staff: [], current: null, ...DEFAULT_STAFF_GATE };
    const venue = await prisma.hospitalityVenue.findUnique({ where: { id: actor.venueId }, select: { staffMode: true, staffIdleSeconds: true, staffAskAfterSend: true } });
    const mode = readStaffMode(venue?.staffMode);
    const gate = gateOf(venue);
    if (!asksWho(mode)) return { mode, staff: [], current: null, ...gate };
    return { mode, staff: await readServers(actor.venueId), current: actor.staffId ?? null, ...gate };
}

/** A manager's choice of when a shared device gives its person up, kept in the trail. */
export async function saveStaffGate(input: StaffGateInput, actor: Actor): Promise<StaffGateView> {
    const before = await readStaffGate(input.venueId);
    const after: StaffGateView = { idleSeconds: input.idleSeconds, askAfterSend: input.askAfterSend };
    if (before.idleSeconds === after.idleSeconds && before.askAfterSend === after.askAfterSend) return before;
    await prisma.$transaction(async (tx) => {
        await tx.hospitalityVenue.update({ where: { id: input.venueId }, data: { staffIdleSeconds: after.idleSeconds, staffAskAfterSend: after.askAfterSend } });
        await audit(tx, actor, { venueId: input.venueId, kind: "staff.gate", payload: { before: { ...before }, after: { ...after } } });
    });
    return after;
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
        where: { id: input.staffId, ...worksAt(venueId), active: true, role: { not: "kitchen" } },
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

/**
 * The other venues a person of `input.venueId` also works at. A venue added
 * must exist and not be archived; when they have a PIN it is asked, checked as
 * theirs, and refused if someone already working there has it - an approval
 * by PIN must name one person. A venue left loses them from its devices.
 */
export async function setStaffVenues(input: StaffVenuesInput, actor: Actor): Promise<string[]> {
    const person = await prisma.hospitalityStaff.findFirst({ where: { id: input.staffId, venueId: input.venueId, active: true }, select: { id: true, name: true, pinHash: true, alsoVenueIds: true } });
    if (!person) throw new HospitalityRefusal("staff.gone");
    const next = otherVenues(input.venueId, input.alsoVenueIds);
    const added = next.filter((v) => !person.alsoVenueIds.includes(v));
    const left = person.alsoVenueIds.filter((v) => !next.includes(v));
    if (added.length === 0 && left.length === 0) return person.alsoVenueIds;
    if (added.length > 0) {
        const found = await prisma.hospitalityVenue.count({ where: { id: { in: added }, archivedAt: null } });
        if (found !== added.length) throw new HospitalityRefusal("moves.venueGone");
        if (person.pinHash) {
            if (!input.pin) throw new HospitalityRefusal("staff.pinToShare", { name: person.name });
            if (!(await verifyLinkPassword(input.pin, person.pinHash))) throw new HospitalityRefusal("staff.wrongPin");
            for (const venueId of added) await refuseTakenPin(venueId, input.pin, person.id);
        }
    }
    await prisma.$transaction(async (tx) => {
        await tx.hospitalityStaff.update({ where: { id: person.id }, data: { alsoVenueIds: next } });
        if (left.length) await tx.hospitalityDevice.updateMany({ where: { venueId: { in: left }, staffId: person.id }, data: { staffId: null, staffSince: null } });
        await audit(tx, actor, { venueId: input.venueId, subjectId: person.id, kind: "staff.venues", payload: { added, left } });
    });
    return next;
}
