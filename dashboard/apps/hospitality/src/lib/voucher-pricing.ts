/**
 * The voucher on a check, as `repriceOrder` (lib/pricing) works it out: what
 * it takes off each line the promotions left alone, read at the moment the
 * voucher was put on the check (so an hours-limited voucher does not vanish
 * when a dish is added later), under the name the receipt shows.
 *
 * Kept apart from lib/gift-cards so pricing never imports the card flows.
 *
 * Server-only.
 */

import type { Prisma } from "@polaris/db";
import { clockAt } from "../model/availability";
import type { Channel } from "../model/availability";
import type { PromoLine } from "../model/promotions";
import { readRules, voucherDiscount, type Refusal } from "../model/gift-cards";

/** The name a voucher's discount carries on a line and on the receipt: unique to the card by its last four. */
export function voucherName(card: { readonly label: string; readonly last4: string }): string {
    return `${card.label || "Voucher"} ·${card.last4}`;
}

export interface VoucherOnCheck {
    readonly lines: ReadonlyMap<string, number>;
    readonly name: string;
    readonly refusal: Refusal | null;
}

export async function voucherOnCheck(
    tx: Prisma.TransactionClient,
    order: { readonly id: string; readonly voucherId: string | null; readonly covers: number },
    lines: readonly PromoLine[],
    taken: ReadonlySet<string>,
    ctx: { readonly channel: Channel; readonly zone: string }
): Promise<VoucherOnCheck | null> {
    if (!order.voucherId) return null;
    const card = await tx.hospitalityGiftCard.findUnique({ where: { id: order.voucherId }, select: { label: true, last4: true, rules: true, status: true } });
    if (!card) return null;
    const hold = await tx.hospitalityGiftCardHold.findUnique({ where: { cardId_orderId: { cardId: order.voucherId, orderId: order.id } }, select: { createdAt: true } });
    const rules = readRules(card.rules);
    const name = voucherName(card);
    if (!rules || card.status === "void") return { lines: new Map(), name, refusal: "void" };
    const at = hold?.createdAt.getTime() ?? Date.now();
    const result = voucherDiscount(rules, lines, { channel: ctx.channel, clock: clockAt(at, ctx.zone), covers: order.covers, taken });
    return { lines: result.lines, name, refusal: result.refusal };
}
