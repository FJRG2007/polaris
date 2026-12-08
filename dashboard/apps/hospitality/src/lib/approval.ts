/**
 * A manager's say-so on a step a waiter may not take alone (voiding what the
 * kitchen already has, reopening a paid check, writing off a walk-out), and a
 * senior PIN on a discount above what the waiters may give (model/discount-limits).
 *
 * Signed in with a Polaris account that can manage Hospitality: the manager
 * is the one acting, nothing more to ask. On a shared device: a manager types
 * their PIN on the same screen. The PIN is checked against the venue's active
 * managers (scrypt, as link passwords are), and wrong ones are counted per
 * device or person: five in ten minutes and it waits, so a short PIN cannot be
 * guessed by trying. Every refusal is in the audit trail.
 *
 * Server-only.
 */

import { worksAt } from "../model/staff-venues";
import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { verifyLinkPassword } from "@polaris/core/link-password";
import { HospitalityRefusal } from "./outcome";
import { audit, type Actor } from "./audit";
import { mayGive, PIN_ROLES, type DiscountLimits, type PinRole } from "../model/discount-limits";
import { own } from "./own-permission";

export interface Approver {
    readonly id: string;
    readonly name: string;
    /**
     * "account": a signed-in manager; "pin": a staff PIN typed on this device;
     * "self": the venue does not ask a manager for this (its void approval is
     * off), so whoever took the step is the one on record.
     */
    readonly via: "account" | "pin" | "self";
}

/** Asks for the approval only when the step needs it, so the lib can be tested without a session. */
export type Approve = (venueId: string) => Promise<Approver>;

/** A discount's say-so: null when whoever is on the screen may give it alone. */
export type ApproveDiscount = (venueId: string, share: number, limits: DiscountLimits) => Promise<Approver | null>;

const WINDOW_MS = 10 * 60_000;
const MAX_FAILURES = 5;

export async function isManagerAccount(actor: Actor): Promise<boolean> {
    if (actor.device) return false;
    const user = await host.session.requireUser();
    return host.session.sessionCan(user, own("hospitality.cash.write"));
}

/**
 * Who typed this PIN, when their role `allows` the step. A right PIN of
 * someone who may not approve this much says so (`tooLow`) and is not counted
 * as a guess; a wrong one is.
 */
async function byPin(actor: Actor, venueId: string, pin: string, allows: (role: PinRole) => boolean, tooLow: ConstructorParameters<typeof HospitalityRefusal>[0]): Promise<Approver> {
    const since = new Date(Date.now() - WINDOW_MS);
    const failures = await prisma.hospitalityAuditEvent.count({
        where: { venueId, kind: "approval.fail", at: { gte: since }, payload: { path: ["by"], equals: actor.id } }
    });
    if (failures >= MAX_FAILURES) throw new HospitalityRefusal("approval.locked");
    const staff = await prisma.hospitalityStaff.findMany({
        where: { ...worksAt(venueId), active: true, role: { in: [...PIN_ROLES] }, pinHash: { not: null } },
        select: { id: true, name: true, role: true, pinHash: true },
        take: 100
    });
    let known = false;
    for (const s of staff) {
        if (!s.pinHash || !(await verifyLinkPassword(pin, s.pinHash))) continue;
        known = true;
        if (allows(s.role as PinRole)) return { id: s.id, name: s.name, via: "pin" };
    }
    if (known) throw new HospitalityRefusal(tooLow);
    await audit(prisma, actor, { venueId, kind: "approval.fail", payload: { by: actor.id } });
    throw new HospitalityRefusal(staff.some((s) => s.role === "manager") ? "approval.wrongPin" : "approval.noManagers");
}

/** The refusals that mean "no manager said yes", as opposed to the step itself being wrong. */
const APPROVAL_REFUSALS = new Set(["approval.needed", "approval.wrongPin", "approval.notManager", "approval.locked", "approval.noManagers"]);

export interface OfflineApproval {
    readonly approvedBy: Approver | null;
    readonly confirmation: "confirmed" | "unconfirmed";
}

/**
 * The say-so on a step a device took with no network (`offlineAt`). The money
 * has already left the drawer by then, so a PIN that does not check out on
 * arrival - or one lost when the tab was closed, since it is never stored on
 * the device - does not undo it: the step is kept, marked unconfirmed, and
 * flagged to the managers. Online, a refusal refuses as always.
 */
export async function offlineApproval(approve: Approve, venueId: string, offlineAt: number | undefined): Promise<OfflineApproval> {
    try {
        return { approvedBy: await approve(venueId), confirmation: "confirmed" };
    } catch (caught) {
        if (offlineAt === undefined || !(caught instanceof HospitalityRefusal) || !APPROVAL_REFUSALS.has(caught.key)) throw caught;
        return { approvedBy: null, confirmation: "unconfirmed" };
    }
}

/** A manager's approval: the signed-in manager, or a manager's PIN. */
export function approver(actor: Actor, pin: string | undefined): Approve {
    return async (venueId) => {
        if (await isManagerAccount(actor)) return { id: actor.id, name: actor.name, via: "account" };
        if (!pin) throw new HospitalityRefusal("approval.needed");
        return byPin(actor, venueId, pin, (role) => role === "manager", "approval.notManager");
    };
}

/**
 * The say-so on voiding what the kitchen already has. A venue asks a
 * manager's PIN for it only when `voidApproval` is on: on for every venue
 * that existed before the setting (it always asked), off for new ones, as the
 * owner asked. Off, the reason is enough, and the
 * person who voided is recorded as having approved it. Every void is in the
 * log either way (model/void-log).
 */
export function voidApprover(actor: Actor, pin: string | undefined): Approve {
    const manager = approver(actor, pin);
    return async (venueId) => {
        const venue = await prisma.hospitalityVenue.findUnique({ where: { id: venueId }, select: { voidApproval: true } });
        if (venue?.voidApproval) return manager(venueId);
        return { id: actor.id, name: actor.name, via: "self" };
    };
}

/**
 * A discount within the waiters' cap needs no one; above it, a PIN whose
 * role's cap covers it (a manager's covers any). A signed-in manager needs none.
 */
export function discountApprover(actor: Actor, pin: string | undefined): ApproveDiscount {
    return async (venueId, share, limits) => {
        if (await isManagerAccount(actor)) return { id: actor.id, name: actor.name, via: "account" };
        if (mayGive("waiter", share, limits)) return null;
        if (!pin) throw new HospitalityRefusal("discount.needsApproval");
        return byPin(actor, venueId, pin, (role) => mayGive(role, share, limits), "discount.overLimit");
    };
}

/** A manual offer limited to some roles: a manager's account, or the PIN of someone with one of them. */
export function promotionApprover(actor: Actor, pin: string | undefined): (venueId: string, roles: readonly string[]) => Promise<Approver | null> {
    return async (venueId, roles) => {
        if (await isManagerAccount(actor)) return { id: actor.id, name: actor.name, via: "account" };
        if (!pin) throw new HospitalityRefusal("promotions.needsApproval");
        return byPin(actor, venueId, pin, (role) => role === "manager" || roles.includes(role), "promotions.notAllowed");
    };
}
