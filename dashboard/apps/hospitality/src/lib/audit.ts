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
import { eventHash, GENESIS } from "./audit-chain";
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
}

/**
 * A linked device acts only on its own venue. Anything else answers as if it
 * did not exist, so a device cannot learn what another venue holds.
 */
export function ownVenue(actor: Actor, venueId: string | null | undefined): void {
    if (actor.device && actor.venueId !== venueId) throw new HospitalityRefusal("orders.gone");
}

export const LIVE = ["open", "billed"];

export interface AuditEntry {
    readonly venueId: string;
    readonly kind: string;
    readonly orderId?: string | null;
    readonly shiftId?: string | null;
    readonly subjectId?: string | null;
    readonly payload?: Record<string, unknown>;
}

type AuditClient = Prisma.TransactionClient | { $transaction<T>(run: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> };

/**
 * Appends one event to the venue's chain (lib/audit-chain.ts). Moving the
 * chain's head locks its row until the transaction ends, so a venue's events
 * are numbered one after the other with no gap and no fork. Given the client
 * rather than a transaction (a refusal recorded on its own), it opens one.
 */
export async function audit(client: AuditClient, actor: Actor, entry: AuditEntry): Promise<void> {
    if ("$transaction" in client) return client.$transaction((tx) => audit(tx, actor, entry));
    const tx = client;
    const link = await tx.hospitalityAuditChain.upsert({
        where: { venueId: entry.venueId },
        create: { venueId: entry.venueId, seq: 1, head: GENESIS },
        update: { seq: { increment: 1 } },
        select: { seq: true, head: true }
    });
    // jsonb keeps what JSON keeps: hashing the same shape the database will hand back.
    const payload = JSON.parse(JSON.stringify(entry.payload ?? {})) as Record<string, unknown>;
    const fields = {
        venueId: entry.venueId,
        seq: link.seq,
        kind: entry.kind,
        orderId: entry.orderId ?? null,
        shiftId: entry.shiftId ?? null,
        subjectId: entry.subjectId ?? null,
        actorId: actor.device ? null : actor.id,
        actorName: actor.name,
        actorKind: actor.device ? "device" : "user",
        payload,
        at: new Date()
    };
    const prevHash = link.head || GENESIS;
    const hash = eventHash(prevHash, fields);
    await tx.hospitalityAuditEvent.create({ data: { ...fields, payload: payload as Prisma.InputJsonValue, prevHash, hash } });
    await tx.hospitalityAuditChain.update({ where: { venueId: entry.venueId }, data: { head: hash } });
}

/**
 * Raises an order's version, which also locks its row until the transaction
 * ends, so concurrent changes to one order run one after the other. With
 * `seen` (the version the device showed when the person acted), a change made
 * on what another device has since changed is refused with "orders.changed"
 * instead of overwriting it. Without it (adding lines, a payment: facts that
 * add up and never overwrite) the change always applies.
 */
export async function touchOrder(tx: Prisma.TransactionClient, orderId: string, actor: Actor, seen?: number): Promise<void> {
    const done = await tx.hospitalityOrder.updateMany({
        where: { id: orderId, status: { in: LIVE }, ...(seen === undefined ? {} : { version: seen }) },
        data: { version: { increment: 1 }, updatedByName: actor.name }
    });
    if (done.count === 0) {
        const now = await tx.hospitalityOrder.findUnique({ where: { id: orderId }, select: { status: true } });
        if (!now) throw new HospitalityRefusal("orders.gone");
        throw new HospitalityRefusal(LIVE.includes(now.status) ? "orders.changed" : "orders.closed");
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
