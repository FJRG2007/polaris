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

import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { verifyLinkPassword } from "@polaris/core/link-password";
import { HospitalityRefusal } from "./outcome";
import { audit, type Actor } from "./audit";
import { mayGive, PIN_ROLES, type DiscountLimits, type PinRole } from "../model/discount-limits";

export interface Approver {
    readonly id: string;
    readonly name: string;
    /** "account": a signed-in manager; "pin": a staff PIN typed on this device. */
    readonly via: "account" | "pin";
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
    return host.session.sessionCan(user, "hospitality.manage");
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
        where: { venueId, active: true, role: { in: [...PIN_ROLES] }, pinHash: { not: null } },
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

/** A manager's approval: the signed-in manager, or a manager's PIN. */
export function approver(actor: Actor, pin: string | undefined): Approve {
    return async (venueId) => {
        if (await isManagerAccount(actor)) return { id: actor.id, name: actor.name, via: "account" };
        if (!pin) throw new HospitalityRefusal("approval.needed");
        return byPin(actor, venueId, pin, (role) => role === "manager", "approval.notManager");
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
