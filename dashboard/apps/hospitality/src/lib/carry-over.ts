/**
 * What a check was given, taken along when its lines join another check (two
 * tables merged, a paid check reopened onto the one open at its table): the
 * discount, the customer and their loyalty reward, the discount voucher, the
 * offer codes and the note.
 *
 * The rule: joining never changes what the two came to apart, and nothing
 * given is dropped without saying so.
 *
 * - A discount on either check becomes one amount off: what each took off its
 *   own lines, added up. A percentage is not stretched over the other's lines.
 * - The customer, the reward and the voucher move to the check joined. A check
 *   holds one of each, so two rewards, two vouchers, a reward for another
 *   customer, or a points reward (it is the check's discount) beside another
 *   discount are refused until one is taken off.
 *
 * Server-only.
 */

import { Prisma } from "@polaris/db";
import { HospitalityRefusal } from "./outcome";
import { discountOf, orderTotals, type Discount, type PricedLine } from "../model/pricing";

export interface Carried {
    readonly discount: Discount | null;
    /** What the carried lines come to before that discount. */
    readonly subtotal: number;
    readonly customerId: string | null;
    readonly rewardKind: string;
    readonly rewardUnits: number;
    readonly rewardLineId: string | null;
    readonly voucherId: string | null;
    readonly promoCode: string;
    readonly promoIds: readonly string[];
    readonly note: string;
}

const NOTE_MAX = 200;

export function subtotalOf(lines: ReadonlyArray<unknown>): number {
    // Lines as stored by this app's own writes; orderTotals reads the fields it needs.
    return orderTotals(lines as readonly PricedLine[]).subtotal;
}

/** Puts `from` on the open check `targetId`; call before its lines are moved there. */
export async function carryOver(tx: Prisma.TransactionClient, from: Carried, targetId: string): Promise<void> {
    const to = await tx.hospitalityOrder.findUniqueOrThrow({
        where: { id: targetId },
        include: { lines: true }
    });
    const reward = from.rewardKind || to.rewardKind;
    if (
        (from.rewardKind && to.rewardKind) ||
        (reward && from.customerId && to.customerId && from.customerId !== to.customerId)
    )
        throw new HospitalityRefusal("orders.mergeRewards");
    const given = from.discount;
    const held = (to.discount ?? null) as Discount | null;
    if ((from.rewardKind === "points" && held) || (to.rewardKind === "points" && given))
        throw new HospitalityRefusal("orders.mergeRewards");
    if (from.voucherId && to.voucherId && from.voucherId !== to.voucherId)
        throw new HospitalityRefusal("orders.mergeVouchers");

    const data: Prisma.HospitalityOrderUpdateInput = {};
    const samePercent = given?.kind === "percent" && held?.kind === "percent" && given.value === held.value;
    if ((given || held?.kind === "percent") && !samePercent) {
        const value = discountOf(from.subtotal, given) + discountOf(subtotalOf(to.lines), held);
        const reason = [...new Set([held?.reason, given?.reason].filter(Boolean))].join(", ");
        data.discount = value > 0 ? { kind: "amount", value, reason } : Prisma.DbNull;
    }
    if (!to.customerId && from.customerId) data.customerId = from.customerId;
    if (from.rewardKind) {
        data.rewardKind = from.rewardKind;
        data.rewardUnits = from.rewardUnits;
        data.rewardLineId = from.rewardLineId;
    }
    if (from.voucherId && !to.voucherId) data.voucherId = from.voucherId;
    if (from.promoCode && !to.promoCode) data.promoCode = from.promoCode;
    if (from.promoIds.length > 0) data.promoIds = [...new Set([...(to.promoIds ?? []), ...from.promoIds])];
    if (from.note && from.note !== to.note)
        data.note = [to.note, from.note].filter(Boolean).join("; ").slice(0, NOTE_MAX);
    if (Object.keys(data).length > 0) await tx.hospitalityOrder.update({ where: { id: targetId }, data });
}
