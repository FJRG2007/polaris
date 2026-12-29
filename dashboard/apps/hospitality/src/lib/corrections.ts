/**
 * Undoing a mistake on a check that is still open, the way a register
 * reverses one: nothing written is changed or removed, a reversing record is
 * added next to it. A payment taken on the wrong check, or the wrong way,
 * is voided by a refund row of kind "void" that names it: the money goes back
 * the way it came (cash from the drawer, a card as a card refund, a gift card
 * onto the card, a tab off the tab), the check owes it again, and the shift
 * the void is made in counts it - a payment from a shift already closed is
 * corrected in today's, and the audit trail says so. A bill already asked for
 * goes back to an open check. Both need a reason and a manager (signed in, or
 * a PIN on this device), and both are in the audit trail with who, when, why.
 *
 * Server-only.
 */

import { openShift } from "./till";
import { prisma } from "@polaris/db";
import { readDiscount } from "./orders";
import { HospitalityRefusal } from "./outcome";
import { creditGiftCards } from "./gift-cards";
import { orderTotals } from "../model/pricing";
import { publishHospitalityChange } from "./live";
import type { Approve, Approver } from "./approval";
import type { ReopenBillInput, VoidPaymentInput } from "../model/till-schemas";
import { audit, LIVE, ownVenue, STANDING, touchOrder, type Actor, holdShift } from "./audit";

function approvedBy(a: Approver) {
    return { id: a.id, name: a.name, via: a.via };
}

/** What is still owed on a live check, counting only the payments that stand. */
async function dueOn(orderId: string): Promise<number> {
    const order = await prisma.hospitalityOrder.findUniqueOrThrow({
        where: { id: orderId },
        include: {
            lines: true,
            payments: { where: STANDING, select: { amount: true, rounding: true } }
        }
    });
    const totals = orderTotals(
        order.lines.map((l) => ({
            ...l,
            modifiers: Array.isArray(l.modifiers) ? (l.modifiers as never) : [],
            discount: readDiscount(l.discount)
        })),
        readDiscount(order.discount),
        order.taxIncluded,
        order.serviceBp
    );
    return Math.max(
        0,
        totals.total - order.payments.reduce((s, p) => s + p.amount + p.rounding, 0)
    );
}

/**
 * Voids one payment on a check still open. The id is the device's, so a
 * retry voids once; a payment already voided answers what is owed now. A
 * paid check is corrected by reopening it or refunding (lib/refunds), never
 * here. Answers what the check owes after it.
 */
export async function voidPayment(
    input: VoidPaymentInput,
    actor: Actor,
    approve: Approve
): Promise<{ due: number }> {
    const payment = await prisma.hospitalityPayment.findUnique({
        where: { id: input.paymentId },
        select: {
            id: true,
            orderId: true,
            shiftId: true,
            method: true,
            accountId: true,
            amount: true,
            tip: true,
            lineIds: true,
            byName: true,
            voided: { select: { id: true } },
            order: { select: { venueId: true, status: true, ticketNo: true } }
        }
    });
    if (!payment) throw new HospitalityRefusal("correction.paymentGone");
    ownVenue(actor, payment.order.venueId);
    const venueId = payment.order.venueId;
    if (payment.voided) return { due: await dueOn(payment.orderId) };
    if (!LIVE.includes(payment.order.status))
        throw new HospitalityRefusal("correction.checkClosed");
    const shift = await openShift(venueId);
    if (!shift) throw new HospitalityRefusal("till.noShift");
    const approval = await approve(venueId);
    // A payment counted in a Z already closed stays in that Z: the void goes into today's shift.
    const afterClose =
        payment.shiftId !== null && payment.shiftId !== shift.id
            ? Boolean(
                  await prisma.hospitalityShift.findFirst({
                      where: { id: payment.shiftId, closedAt: { not: null } },
                      select: { id: true }
                  })
              )
            : false;
    const done = await prisma.$transaction(async (tx) => {
        // The lock: a second till voiding or charging the same check waits here.
        await touchOrder(tx, payment.orderId, actor);
        if (
            await tx.hospitalityRefund.findFirst({
                where: { OR: [{ id: input.id }, { paymentId: payment.id }] },
                select: { id: true }
            })
        )
            return false;
        await holdShift(tx, shift.id);
        await tx.hospitalityRefund.create({
            data: {
                id: input.id,
                orderId: payment.orderId,
                shiftId: shift.id,
                kind: "void",
                method: payment.method,
                accountId: payment.accountId,
                amount: payment.amount,
                tip: payment.tip,
                lineIds: payment.lineIds,
                reason: input.reason,
                paymentId: payment.id,
                approvedById: approval.via === "account" ? approval.id : null,
                approvedByName: approval.name,
                byId: actor.device ? null : actor.id,
                byName: actor.name
            }
        });
        // Paid with a gift card: what it paid goes back onto the card.
        if (payment.method === "giftCard")
            await creditGiftCards(tx, payment.orderId, payment.amount, input.id, actor);
        await audit(tx, actor, {
            venueId,
            orderId: payment.orderId,
            shiftId: shift.id,
            subjectId: payment.id,
            kind: "payment.void",
            payload: {
                voidId: input.id,
                method: payment.method,
                accountId: payment.accountId,
                amount: payment.amount,
                tip: payment.tip,
                lineIds: payment.lineIds,
                takenBy: payment.byName,
                paidInShift: payment.shiftId,
                afterClose,
                reason: input.reason,
                note: input.note,
                approvedBy: approvedBy(approval)
            }
        });
        return true;
    });
    if (done) {
        publishHospitalityChange({ venueId, actorId: actor.id, topic: "orders" });
        publishHospitalityChange({ venueId, actorId: actor.id, topic: "cash" });
    }
    return { due: await dueOn(payment.orderId) };
}

/**
 * A bill already asked for ("to pay") goes back to an open check, to add to
 * it or change it before it is charged. A check that is open already changes
 * nothing; a paid one is reopened from the paid checks (lib/refunds).
 */
export async function reopenBill(
    input: ReopenBillInput,
    actor: Actor,
    approve: Approve
): Promise<void> {
    const order = await prisma.hospitalityOrder.findUnique({
        where: { id: input.orderId },
        select: { venueId: true, status: true }
    });
    if (!order) throw new HospitalityRefusal("orders.gone");
    ownVenue(actor, order.venueId);
    if (order.status === "open") return;
    if (order.status !== "billed") throw new HospitalityRefusal("orders.closed");
    const approval = await approve(order.venueId);
    await prisma.$transaction(async (tx) => {
        await touchOrder(tx, input.orderId, actor, input.version);
        await tx.hospitalityOrder.update({
            where: { id: input.orderId },
            data: { status: "open" }
        });
        await audit(tx, actor, {
            venueId: order.venueId,
            orderId: input.orderId,
            kind: "order.unbilled",
            payload: { reason: input.reason, note: input.note, approvedBy: approvedBy(approval) }
        });
    });
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
}
