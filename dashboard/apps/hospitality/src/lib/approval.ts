/**
 * A manager's say-so on a step a waiter may not take alone (voiding what the
 * kitchen already has, reopening a paid check, writing off a walk-out).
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

export interface Approver {
    readonly id: string;
    readonly name: string;
    /** "account": a signed-in manager; "pin": a manager's PIN on this device. */
    readonly via: "account" | "pin";
}

/** Asks for the approval only when the step needs it, so the lib can be tested without a session. */
export type Approve = (venueId: string) => Promise<Approver>;

const WINDOW_MS = 10 * 60_000;
const MAX_FAILURES = 5;

export async function isManagerAccount(actor: Actor): Promise<boolean> {
    if (actor.device) return false;
    const user = await host.session.requireUser();
    return host.session.sessionCan(user, "hospitality.manage");
}

export function approver(actor: Actor, pin: string | undefined): Approve {
    return async (venueId) => {
        if (await isManagerAccount(actor)) return { id: actor.id, name: actor.name, via: "account" };
        if (!pin) throw new HospitalityRefusal("approval.needed");
        const since = new Date(Date.now() - WINDOW_MS);
        const failures = await prisma.hospitalityAuditEvent.count({
            where: { venueId, kind: "approval.fail", at: { gte: since }, payload: { path: ["by"], equals: actor.id } }
        });
        if (failures >= MAX_FAILURES) throw new HospitalityRefusal("approval.locked");
        const managers = await prisma.hospitalityStaff.findMany({
            where: { venueId, active: true, role: "manager", pinHash: { not: null } },
            select: { id: true, name: true, pinHash: true },
            take: 50
        });
        for (const m of managers) {
            if (m.pinHash && (await verifyLinkPassword(pin, m.pinHash))) return { id: m.id, name: m.name, via: "pin" };
        }
        await audit(prisma, actor, { venueId, kind: "approval.fail", payload: { by: actor.id } });
        throw new HospitalityRefusal(managers.length === 0 ? "approval.noManagers" : "approval.wrongPin");
    };
}
