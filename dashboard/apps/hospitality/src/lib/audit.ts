/**
 * The audit trail and the per-order version. Both are written inside the
 * transaction of the change they describe, so there is never a change without
 * its record or a record of a change that did not happen. The table is
 * append-only in the database itself (a trigger refuses updates and deletes).
 *
 * Server-only.
 */

import { Prisma } from "@polaris/db";
import { HospitalityRefusal } from "./outcome";
import type { DeviceRole } from "../model/device-roles";

export interface Actor {
    readonly id: string;
    readonly name: string;
    /** A linked device acting without a Polaris account. */
    readonly device?: boolean;
    /** The one venue a linked device may touch. */
    readonly venueId?: string;
    /** What a linked device is for (`model/device-roles`). */
    readonly role?: DeviceRole;
    /** The staff profile serving on a shared device, when the venue asks who is serving. */
    readonly staffId?: string;
    /** A Polaris instance admin (never a device): reaches every organization's shelf. */
    readonly isAdmin?: boolean;
    /** Venues of organizations this signed-in person is not a member of. */
    readonly barred?: ReadonlySet<string>;
}

/**
 * A linked device acts only on its own venue. Anything else answers as if it
 * did not exist, so a device cannot learn what another venue holds.
 */
export function ownVenue(actor: Actor, venueId: string | null | undefined): void {
    if (actor.device && actor.venueId !== venueId) throw new HospitalityRefusal("orders.gone");
    if (venueId && actor.barred?.has(venueId)) throw new HospitalityRefusal("orders.gone");
}

/**
 * Keeps the shift open until the transaction ends: money is never written into
 * a till that closed a moment ago, and the close waits for money being written.
 */
export async function holdShift(tx: Prisma.TransactionClient, shiftId: string): Promise<void> {
    const held = await tx.hospitalityShift.updateMany({
        where: { id: shiftId, closedAt: null },
        data: { closedAt: null }
    });
    if (held.count === 0) throw new HospitalityRefusal("till.noShift");
}

export const LIVE = ["open", "billed"];

/**
 * The payments that still stand on a check: a payment voided while the check
 * was open (lib/corrections) stays as it was written and is left out of what
 * the check has been paid. The shift's report reads every payment and every
 * void, so the money of both is counted where it moved.
 */
export const STANDING = { voided: { is: null } } satisfies Prisma.HospitalityPaymentWhereInput;

export interface AuditEntry {
    readonly venueId: string;
    readonly kind: string;
    readonly orderId?: string | null;
    readonly shiftId?: string | null;
    readonly subjectId?: string | null;
    readonly payload?: Record<string, unknown>;
}

export function audit(tx: Prisma.TransactionClient, actor: Actor, entry: AuditEntry) {
    return tx.hospitalityAuditEvent.create({
        data: {
            venueId: entry.venueId,
            kind: entry.kind,
            orderId: entry.orderId ?? null,
            shiftId: entry.shiftId ?? null,
            subjectId: entry.subjectId ?? null,
            actorId: actor.device ? null : actor.id,
            actorName: actor.name,
            actorKind: actor.device ? "device" : "user",
            payload: (entry.payload ?? {}) as Prisma.InputJsonValue
        }
    });
}

/**
 * Raises an order's version, which also locks its row until the transaction
 * ends, so concurrent changes to one order run one after the other. With
 * `seen` (the version the device showed when the person acted), a change made
 * on what another device has since changed is refused with "orders.changed"
 * instead of overwriting it. Without it (adding lines, a payment: facts that
 * add up and never overwrite) the change always applies.
 */
export async function touchOrder(
    tx: Prisma.TransactionClient,
    orderId: string,
    actor: Actor,
    seen?: number
): Promise<void> {
    const done = await tx.hospitalityOrder.updateMany({
        where: {
            id: orderId,
            status: { in: LIVE },
            ...(seen === undefined ? {} : { version: seen })
        },
        data: { version: { increment: 1 }, updatedByName: actor.name }
    });
    if (done.count === 0) {
        const now = await tx.hospitalityOrder.findUnique({
            where: { id: orderId },
            select: { status: true }
        });
        if (!now) throw new HospitalityRefusal("orders.gone");
        throw new HospitalityRefusal(
            LIVE.includes(now.status) ? "orders.changed" : "orders.closed"
        );
    }
}

/** The next number of a venue's counter (tickets, Z reports, pickup numbers), taken inside the caller's transaction. */
export async function nextNumber(tx: Prisma.TransactionClient, key: string): Promise<number> {
    const row = await tx.hospitalityCounter.upsert({
        where: { key },
        create: { key, value: 1 },
        update: { value: { increment: 1 } }
    });
    return row.value;
}
