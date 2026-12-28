/**
 * What was paid on a live check stays covered by it: a change that would leave
 * the check totaling less than it was paid is refused, since that check could
 * never be closed. Voiding the payment first is the way through.
 *
 * Server-only.
 */

import { STANDING } from "./audit";
import { HospitalityRefusal } from "./outcome";
import type { Prisma } from "@polaris/db";
import { orderTotals, type PricedLine } from "../model/pricing";

export async function assertPaidCovered(tx: Prisma.TransactionClient, orderId: string): Promise<void> {
    const payments = await tx.hospitalityPayment.findMany({
        where: { orderId, ...STANDING },
        select: { amount: true, rounding: true }
    });
    const paid = payments.reduce((sum, p) => sum + p.amount + p.rounding, 0);
    if (paid <= 0) return;
    const order = await tx.hospitalityOrder.findUniqueOrThrow({
        where: { id: orderId },
        include: { lines: true }
    });
    // Stored as JSON by this app's own writes; orderTotals reads the fields it needs.
    const lines = order.lines as unknown as PricedLine[];
    const discount = order.discount as Parameters<typeof orderTotals>[1];
    if (orderTotals(lines, discount, order.taxIncluded, order.serviceBp).total < paid)
        throw new HospitalityRefusal("orders.belowPaid");
}
