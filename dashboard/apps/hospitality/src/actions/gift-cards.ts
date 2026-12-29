"use server";

/**
 * Gift cards and vouchers. Selling, topping up, reading a code, paying and
 * putting a voucher on a check are till work (a device with "pay", or
 * "service" for the voucher, as offers are); issuing vouchers, void, reissue,
 * the list and the liability are a manager's.
 */

import { z } from "zod";
import { ownVenue } from "../lib/audit";
import * as cards from "../lib/gift-cards";
import * as gift from "../model/gift-cards";
import * as print from "../lib/gift-card-print";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { scoped } from "../lib/reach";

const codeField = z.string().trim().min(1).max(40);

export async function sellGiftCardAction(raw: unknown): Promise<Outcome<{ id: string; printed: string | null }>> {
    const input = gift.sellGiftCardInput.and(z.object({ code: codeField, print: z.boolean().default(true) })).safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.payments.write", scoped(input.data, async (user) => {
        const sold = await cards.sellGiftCard(input.data, user);
        const printed = input.data.print ? await print.printCardQuietly(input.data.venueId, sold.id, input.data.code) : null;
        return { id: sold.id, printed };
    }), "pay");
}

export async function topUpGiftCardAction(raw: unknown): Promise<Outcome<{ balance: number }>> {
    const input = gift.topUpInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.payments.write", scoped(input.data, async (user) => cards.topUp(input.data, user)), "pay");
}

const lookUpInput = gift.codeInput.extend({ orderId: z.string().uuid().nullable().default(null), amount: z.number().int().min(0).max(10_000_000).default(0) });

/** A code read at the till; with a check and an amount, a gift card's money is held for it. */
export async function lookUpCardAction(raw: unknown): Promise<Outcome<{ card: cards.CardView; refusal: gift.Refusal | null }>> {
    const input = lookUpInput.safeParse(raw);
    if (!input.success) return invalid();
    const { venueId, code, orderId, amount } = input.data;
    return outcome("hospitality.payments.write", async (user) => cards.lookUp(venueId, code, user, orderId && amount > 0 ? { orderId, amount } : undefined), "pay");
}

export async function setVoucherAction(raw: unknown): Promise<Outcome<{ off: number; currency: string }>> {
    const input = gift.voucherOnOrderInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.payments.write", async (user) => cards.setVoucher(input.data.orderId, input.data.code, user), "service");
}

export async function issueVouchersAction(raw: unknown): Promise<Outcome<{ ids: string[] }>> {
    const input = gift.issueVouchersInput.and(z.object({ codes: z.array(codeField).min(1).max(500) })).safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.customers.manage", scoped(input.data, async (user) => cards.issueVouchers(input.data, user)));
}

export async function listCardsAction(raw: unknown): Promise<Outcome<{ cards: cards.CardView[]; next: string | null; report: cards.GiftReport | null }>> {
    const input = gift.cardListInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.customers.manage", scoped(input.data, async () => {
        // The liability rides along with the first page: one request draws the whole panel.
        const [page, report] = await Promise.all([cards.listCards(input.data), input.data.cursor ? null : cards.giftReport(input.data.venueId)]);
        return { ...page, report };
    }));
}

export async function cardDetailAction(raw: unknown): Promise<Outcome<Awaited<ReturnType<typeof cards.cardDetail>>>> {
    const input = z.object({ venueId: z.string().uuid(), id: z.string().uuid() }).safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.customers.manage", scoped(input.data, async () => cards.cardDetail(input.data.venueId, input.data.id), { cardId: input.data.id }));
}

export async function voidCardAction(raw: unknown): Promise<Outcome<object>> {
    const input = gift.voidCardInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.customers.manage", scoped(input.data, async (user) => (await cards.voidCard(input.data.venueId, input.data.id, input.data.reason, user), {}), { cardId: input.data.id }));
}

export async function reissueCardAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = gift.reissueInput.and(z.object({ code: codeField })).safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.customers.manage", scoped(input.data, async (user) => cards.reissue(input.data.venueId, input.data.id, input.data.reason, input.data.code, user), { cardId: input.data.id }));
}

/** Prints a card on the till printer; the code must be the card's own (only its hash is stored). */
export async function printCardAction(raw: unknown): Promise<Outcome<{ printed: string }>> {
    const input = z.object({ venueId: z.string().uuid(), id: z.string().uuid(), code: codeField }).safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.payments.write", async (user) => {
        ownVenue(user, input.data.venueId);
        return { printed: await print.printCard(input.data.venueId, input.data.id, input.data.code) };
    }, "pay");
}
