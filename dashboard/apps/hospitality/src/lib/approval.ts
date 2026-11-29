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
import { LOSS_PREVENTION_DEFAULTS, readLossPrevention } from "../model/loss-prevention";

export interface Approver {
    readonly id: string;
    readonly name: string;
    /** "account": a signed-in manager; "pin": a staff PIN typed on this device. */
    readonly via: "account" | "pin";
}

/**
 * Asks for the approval only when the step needs it, so the lib can be tested
 * without a session. `orderId`: the check the step is on, whose own waiter
 * may not be the one who approves it (`secondPerson`, model/loss-prevention).
 */
export type Approve = (venueId: string, orderId?: string | null) => Promise<Approver>;

/** A discount's say-so: null when whoever is on the screen may give it alone. */
export type ApproveDiscount = (venueId: string, share: number, limits: DiscountLimits, orderId?: string | null) => Promise<Approver | null>;

interface CheckOwner {
    readonly waiterId: string | null;
    readonly staffId: string | null;
}

/**
 * Whose check the step is on, when the venue asks for a second person (the
 * default). The settings are read total and a read that fails keeps the
 * strict default; the check itself is read as any other.
 */
async function ownerOf(venueId: string, orderId: string | null | undefined): Promise<CheckOwner | null> {
    if (!orderId) return null;
    let settings = LOSS_PREVENTION_DEFAULTS;
    try {
        settings = readLossPrevention((await prisma.hospitalityVenue.findUnique({ where: { id: venueId }, select: { lossPrevention: true } }))?.lossPrevention);
    } catch {
        settings = LOSS_PREVENTION_DEFAULTS;
    }
    if (!settings.secondPerson) return null;
    const order = await prisma.hospitalityOrder.findUnique({ where: { id: orderId }, select: { waiterId: true, staffId: true } });
    return order ? { waiterId: order.waiterId ?? null, staffId: order.staffId ?? null } : null;
}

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
async function byPin(actor: Actor, venueId: string, pin: string, allows: (role: PinRole) => boolean, tooLow: ConstructorParameters<typeof HospitalityRefusal>[0], owner: CheckOwner | null = null): Promise<Approver> {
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
    let self = false;
    for (const s of staff) {
        if (!s.pinHash || !(await verifyLinkPassword(pin, s.pinHash))) continue;
        known = true;
        // The check's own waiter does not sign off on their own check.
        if (owner?.staffId && s.id === owner.staffId) {
            self = true;
            continue;
        }
        if (allows(s.role as PinRole)) return { id: s.id, name: s.name, via: "pin" };
    }
    if (self) {
        await audit(prisma, actor, { venueId, kind: "approval.self", payload: { by: actor.id, staffId: owner?.staffId } });
        throw new HospitalityRefusal("approval.samePerson");
    }
    if (known) throw new HospitalityRefusal(tooLow);
    await audit(prisma, actor, { venueId, kind: "approval.fail", payload: { by: actor.id } });
    throw new HospitalityRefusal(staff.some((s) => s.role === "manager") ? "approval.wrongPin" : "approval.noManagers");
}

/** The refusals that mean "no manager said yes", as opposed to the step itself being wrong. */
const APPROVAL_REFUSALS = new Set(["approval.needed", "approval.wrongPin", "approval.notManager", "approval.locked", "approval.noManagers", "approval.samePerson"]);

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
export async function offlineApproval(approve: Approve, venueId: string, offlineAt: number | undefined, orderId?: string | null): Promise<OfflineApproval> {
    try {
        return { approvedBy: await approve(venueId, orderId), confirmation: "confirmed" };
    } catch (caught) {
        if (offlineAt === undefined || !(caught instanceof HospitalityRefusal) || !APPROVAL_REFUSALS.has(caught.key)) throw caught;
        return { approvedBy: null, confirmation: "unconfirmed" };
    }
}

/** A manager's approval: the signed-in manager, or a manager's PIN. */
export function approver(actor: Actor, pin: string | undefined): Approve {
    return async (venueId, orderId) => {
        const owner = await ownerOf(venueId, orderId);
        if (await isManagerAccount(actor)) {
            // A manager signed in approves alone, except on a check of their own: another manager's PIN does.
            if (!owner || owner.waiterId !== actor.id) return { id: actor.id, name: actor.name, via: "account" };
            if (!pin) throw new HospitalityRefusal("approval.samePerson");
        } else if (!pin) throw new HospitalityRefusal("approval.needed");
        return byPin(actor, venueId, pin, (role) => role === "manager", "approval.notManager", owner);
    };
}

/**
 * A discount within the waiters' cap needs no one; above it, a PIN whose
 * role's cap covers it (a manager's covers any). A signed-in manager needs none.
 */
export function discountApprover(actor: Actor, pin: string | undefined): ApproveDiscount {
    return async (venueId, share, limits, orderId) => {
        const within = mayGive("waiter", share, limits);
        const owner = within ? null : await ownerOf(venueId, orderId);
        if (await isManagerAccount(actor)) {
            if (!owner || owner.waiterId !== actor.id) return { id: actor.id, name: actor.name, via: "account" };
            if (!pin) throw new HospitalityRefusal("approval.samePerson");
        } else {
            if (within) return null;
            if (!pin) throw new HospitalityRefusal("discount.needsApproval");
        }
        return byPin(actor, venueId, pin, (role) => mayGive(role, share, limits), "discount.overLimit", owner);
    };
}
