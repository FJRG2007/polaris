/**
 * Takeaway numbers on the calling screen. An order is called when the kitchen
 * bumps its last line (markLines) or by hand, and leaves the screen when it is
 * collected or half an hour after its call. Every step is idempotent: a second
 * tap or a replay changes nothing and writes no second audit row.
 */

import { Prisma, prisma } from "@polaris/db";
import { HospitalityRefusal } from "./outcome";
import { audit, ownVenue, type Actor } from "./audit";
import { publishHospitalityChange } from "./live";
import { forgetPickupAlerts, tellGuestsReady } from "./pickup-push";
import { allFiredReady, callingBoard, CALLED_FOR_MS, type CallingBoard } from "../model/pickup";

/** Orders still waiting to be collected, newest number of the last twelve hours first. */
export async function readCalling(venueId: string, now = Date.now()): Promise<CallingBoard> {
    const rows = await prisma.hospitalityOrder.findMany({
        where: {
            venueId,
            pickupNo: { not: null },
            collectedAt: null,
            status: { in: ["open", "billed", "paid"] },
            openedAt: { gte: new Date(now - 12 * 3_600_000) },
            OR: [{ readyAt: null }, { readyAt: { gte: new Date(now - CALLED_FOR_MS) } }]
        },
        orderBy: { openedAt: "desc" },
        select: { id: true, pickupNo: true, readyAt: true, _count: { select: { lines: { where: { status: { in: ["sent", "ready", "served"] } } } } } },
        take: 200
    });
    return callingBoard(rows.map((r) => ({ id: r.id, pickupNo: r.pickupNo ?? 0, readyAt: r.readyAt, fired: r._count.lines })), now);
}

async function numbered(orderId: string, actor: Actor) {
    const order = await prisma.hospitalityOrder.findUnique({ where: { id: orderId }, select: { venueId: true, pickupNo: true, status: true } });
    if (!order) throw new HospitalityRefusal("orders.gone");
    ownVenue(actor, order.venueId);
    if (order.pickupNo === null) throw new HospitalityRefusal("pickup.notTakeaway");
    if (order.status === "void" || order.status === "walkout") throw new HospitalityRefusal("orders.closed");
    return order;
}

/** Calls the number (ready) or takes the call back. A collected order is not called again. */
export async function callOrder(orderId: string, ready: boolean, actor: Actor): Promise<void> {
    const order = await numbered(orderId, actor);
    const changed = await prisma.$transaction(async (tx) => {
        const done = await tx.hospitalityOrder.updateMany({
            where: { id: orderId, collectedAt: null, readyAt: ready ? null : { not: null } },
            data: { readyAt: ready ? new Date() : null }
        });
        if (done.count > 0) await audit(tx, actor, { venueId: order.venueId, orderId, kind: ready ? "pickup.ready" : "pickup.recall", payload: { pickupNo: order.pickupNo } });
        return done.count > 0;
    });
    if (changed) publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
    // Not awaited: the push service may take seconds, and the call is already made.
    if (changed && ready) void tellGuestsReady([orderId]);
}

/** Handed to the customer: off the calling screen. `collected: false` puts it back (undo). */
export async function collectOrder(orderId: string, collected: boolean, actor: Actor): Promise<void> {
    const order = await numbered(orderId, actor);
    const changed = await prisma.$transaction(async (tx) => {
        const done = await tx.hospitalityOrder.updateMany({
            where: { id: orderId, collectedAt: collected ? null : { not: null } },
            data: { collectedAt: collected ? new Date() : null }
        });
        if (done.count > 0) await audit(tx, actor, { venueId: order.venueId, orderId, kind: collected ? "pickup.collected" : "pickup.uncollected", payload: { pickupNo: order.pickupNo } });
        return done.count > 0;
    });
    if (changed) publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
    if (changed && collected) await forgetPickupAlerts(orderId);
}

/**
 * After the kitchen bumps or recalls lines: a numbered order whose every line is
 * ready is called, and one with a line recalled is taken off the call. Runs in
 * the bump's transaction, so the call and the bump land together.
 */
export async function callWhenReady(tx: Prisma.TransactionClient, orderIds: readonly string[], actor: Actor, venueId: string): Promise<boolean> {
    if (orderIds.length === 0) return false;
    let changed = false;
    const orders = await tx.hospitalityOrder.findMany({
        where: { id: { in: [...orderIds] }, pickupNo: { not: null }, collectedAt: null },
        select: { id: true, pickupNo: true, readyAt: true, lines: { select: { status: true } } }
    });
    for (const order of orders) {
        const ready = allFiredReady(order.lines.map((l) => l.status));
        if (ready === (order.readyAt !== null)) continue;
        const done = await tx.hospitalityOrder.updateMany({
            where: { id: order.id, readyAt: ready ? null : { not: null } },
            data: { readyAt: ready ? new Date() : null }
        });
        if (done.count === 0) continue;
        changed = true;
        await audit(tx, actor, { venueId, orderId: order.id, kind: ready ? "pickup.ready" : "pickup.recall", payload: { pickupNo: order.pickupNo, auto: true } });
    }
    return changed;
}
