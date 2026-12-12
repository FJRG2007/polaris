/**
 * Gift cards and vouchers on the server: selling and topping up a gift card at
 * the till, issuing vouchers, looking a code up with the reason it cannot be
 * taken, a voucher on a check, a gift card as a payment, giving money back to
 * the card a refund came from, void and reissue, the list, one card's history
 * and the liability.
 *
 * Money: a card's balance only ever changes in the same transaction as the
 * append-only move that explains it, under a lock on the card's row, and the
 * database refuses a balance below zero or uses past the limit - two tills, or
 * a device replaying what it took offline, can never spend the same euro twice.
 * A till that reads a card for a check holds that money (or that use) for the
 * check for a few hours, so a payment queued while the network was down still
 * finds it on arrival; if it does not, the payment is refused on arrival and
 * the check stays open owing it, where the till shows it.
 *
 * Tax (Spain, and the EU voucher directive 2016/1065): a gift card that can
 * pay for anything on the menu is a multi-purpose voucher - selling it is not
 * a sale and carries no VAT, so it never gets a ticket number or an invoice
 * record; the VAT is due on the check it pays, which is invoiced as always. A
 * discount voucher lowers the price of the check it is used on.
 *
 * Codes: made on the device (model/gift-cards newCode, a cryptographic
 * source), so a retried sale or issue answers the same code; only their
 * SHA-256 and last four characters are stored.
 *
 * Server-only.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { createHash } from "node:crypto";
import { repriceOrder } from "./pricing";
import { readModifiers } from "./orders";
import { Prisma, prisma } from "@polaris/db";
import { HospitalityRefusal } from "./outcome";
import { voucherName } from "./voucher-pricing";
import { publishHospitalityChange } from "./live";
import type { PromoLine } from "../model/promotions";
import { channelOf, clockAt, venueZone } from "../model/availability";
import { audit, LIVE, ownVenue, touchOrder, type Actor } from "./audit";
import * as gift from "../model/gift-cards";

type Tx = Prisma.TransactionClient;

export function codeHash(code: string): string {
    return createHash("sha256").update(code).digest("hex");
}

function refuse(reason: gift.Refusal): never {
    throw new HospitalityRefusal(`gift.refusals.${reason}`);
}

/** The venue's day (YYYY-MM-DD) now, in its own time zone. */
async function venueClock(db: Tx | typeof prisma, venueId: string) {
    const venue = await db.hospitalityVenue.findUnique({
        where: { id: venueId },
        select: { timeZone: true, country: true, currency: true }
    });
    const zone = venueZone(venue ?? {});
    return { zone, clock: clockAt(Date.now(), zone), currency: venue?.currency ?? "EUR" };
}

async function openShiftId(db: Tx | typeof prisma, venueId: string): Promise<string> {
    const shift = await db.hospitalityShift.findFirst({
        where: { venueId, closedAt: null },
        orderBy: { openedAt: "desc" },
        select: { id: true }
    });
    if (!shift) throw new HospitalityRefusal("till.noShift");
    return shift.id;
}

const CARD_SELECT = {
    id: true,
    venueId: true,
    venueIds: true,
    kind: true,
    last4: true,
    label: true,
    recipient: true,
    message: true,
    status: true,
    loaded: true,
    balance: true,
    rules: true,
    uses: true,
    maxUses: true,
    startsOn: true,
    expiresOn: true,
    voidReason: true,
    replacedBy: true,
    reissuedFrom: true,
    byName: true,
    createdAt: true,
    batchId: true
} as const;
type CardRow = Prisma.HospitalityGiftCardGetPayload<{ select: typeof CARD_SELECT }>;

/** The row a typed code names, or the reason there is none (a typo is caught before any lookup). */
async function cardByCode(db: Tx | typeof prisma, typed: string): Promise<CardRow> {
    const code = gift.readCode(typed);
    if (!code) refuse("typo");
    const card = await db.hospitalityGiftCard.findUnique({
        where: { codeHash: codeHash(code) },
        select: CARD_SELECT
    });
    if (!card) refuse("unknown");
    return card;
}

/** Takes the card's row lock for the rest of the transaction: a second till waits here, then sees this one's change. */
async function lockCard(tx: Tx, id: string): Promise<CardRow> {
    await tx.hospitalityGiftCard.update({
        where: { id },
        data: { updatedAt: new Date() },
        select: { id: true }
    });
    return tx.hospitalityGiftCard.findUniqueOrThrow({ where: { id }, select: CARD_SELECT });
}

async function holdsOf(db: Tx | typeof prisma, cardId: string) {
    const rows = await db.hospitalityGiftCardHold.findMany({
        where: { cardId },
        select: { orderId: true, amount: true, expiresAt: true },
        take: 100
    });
    return rows.map((h) => ({
        orderId: h.orderId,
        amount: h.amount,
        expiresAt: h.expiresAt.getTime()
    }));
}

export interface CardView {
    readonly id: string;
    readonly kind: string;
    readonly last4: string;
    readonly label: string;
    readonly recipient: string;
    readonly message: string;
    readonly status: "live" | "spent" | "expired" | "void";
    readonly loaded: number;
    readonly balance: number;
    /** What it can pay for the check asked about: the balance less other checks' holds. */
    readonly available: number;
    readonly uses: number;
    readonly maxUses: number;
    readonly startsOn: string | null;
    readonly expiresOn: string | null;
    readonly venueIds: readonly string[];
    readonly rules: gift.VoucherRules | null;
    readonly voidReason: string;
    readonly replacedBy: string | null;
    readonly reissuedFrom: string | null;
    readonly createdAt: string;
    readonly byName: string;
}

function view(card: CardRow, date: string, free: number): CardView {
    return {
        id: card.id,
        kind: card.kind,
        last4: card.last4,
        label: card.label,
        recipient: card.recipient,
        message: card.message,
        status: gift.cardStatus(card, date),
        loaded: card.loaded,
        balance: card.balance,
        available: free,
        uses: card.uses,
        maxUses: card.maxUses,
        startsOn: card.startsOn,
        expiresOn: card.expiresOn,
        venueIds: card.venueIds,
        rules: gift.readRules(card.rules),
        voidReason: card.voidReason,
        replacedBy: card.replacedBy,
        reissuedFrom: card.reissuedFrom,
        createdAt: card.createdAt.toISOString(),
        byName: card.byName
    };
}

/** Sells a gift card at the till: the money goes into the shift (not the sales), the card holds it. */
export async function sellGiftCard(
    input: gift.SellGiftCardInput & { readonly code: string },
    actor: Actor
): Promise<{ id: string }> {
    ownVenue(actor, input.venueId);
    const code = gift.readCode(input.code);
    if (!code) refuse("typo");
    const hash = codeHash(code);
    await prisma.$transaction(async (tx) => {
        // A retry of a sale already made sells nothing more.
        if (
            await tx.hospitalityGiftCardMove.findUnique({
                where: { id: input.moveId },
                select: { id: true }
            })
        )
            return;
        const shiftId = await openShiftId(tx, input.venueId);
        await tx.hospitalityGiftCard.create({
            data: {
                id: input.id,
                venueId: input.venueId,
                venueIds: input.venueIds,
                kind: "giftCard",
                codeHash: hash,
                last4: gift.last4(code),
                recipient: input.recipient,
                message: input.message,
                loaded: input.amount,
                balance: input.amount,
                maxUses: 0,
                startsOn: input.startsOn,
                expiresOn: input.expiresOn,
                byName: actor.name
            }
        });
        await tx.hospitalityGiftCardMove.create({
            data: {
                id: input.moveId,
                cardId: input.id,
                venueId: input.venueId,
                kind: "issue",
                amount: input.amount,
                balanceAfter: input.amount,
                method: input.method,
                shiftId,
                byName: actor.name
            }
        });
        await audit(tx, actor, {
            venueId: input.venueId,
            shiftId,
            subjectId: input.id,
            kind: "giftCard.sell",
            payload: {
                amount: input.amount,
                method: input.method,
                last4: gift.last4(code),
                expiresOn: input.expiresOn
            }
        });
    });
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "cash" });
    return { id: input.id };
}

/** Adds money to a live gift card, paid for at the till like a sale. */
export async function topUp(input: gift.TopUpInput, actor: Actor): Promise<{ balance: number }> {
    ownVenue(actor, input.venueId);
    const { clock } = await venueClock(prisma, input.venueId);
    const balance = await prisma.$transaction(async (tx) => {
        const found = await cardByCode(tx, input.code);
        if (found.kind !== "giftCard") refuse("isVoucher");
        // Topped up from a card's page: the code in hand must be that card's.
        if (input.cardId && input.cardId !== found.id) refuse("unknown");
        const done = await tx.hospitalityGiftCardMove.findUnique({
            where: { id: input.moveId },
            select: { balanceAfter: true }
        });
        if (done) return done.balanceAfter;
        const card = await lockCard(tx, found.id);
        const refusal = gift.cardRefusal(card, { venueId: input.venueId, date: clock.date });
        if (refusal && refusal !== "empty") refuse(refusal);
        const shiftId = await openShiftId(tx, input.venueId);
        const after = card.balance + input.amount;
        await tx.hospitalityGiftCard.update({
            where: { id: card.id },
            data: { balance: after, loaded: { increment: input.amount } },
            select: { id: true }
        });
        await tx.hospitalityGiftCardMove.create({
            data: {
                id: input.moveId,
                cardId: card.id,
                venueId: input.venueId,
                kind: "topUp",
                amount: input.amount,
                balanceAfter: after,
                method: input.method,
                shiftId,
                byName: actor.name
            }
        });
        await audit(tx, actor, {
            venueId: input.venueId,
            shiftId,
            subjectId: card.id,
            kind: "giftCard.topUp",
            payload: { amount: input.amount, method: input.method, last4: card.last4 }
        });
        return after;
    });
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "cash" });
    return { balance };
}

/** Issues vouchers: one, or a whole campaign with the same rules. Codes are the device's (one each). */
export async function issueVouchers(
    input: gift.IssueVouchersInput & { readonly codes: readonly string[] },
    actor: Actor
): Promise<{ ids: string[] }> {
    if (input.codes.length !== input.count) throw new HospitalityRefusal("errors.checkInput");
    const codes = input.codes.map((typed) => gift.readCode(typed));
    if (codes.some((c) => c === null) || new Set(codes).size !== codes.length)
        throw new HospitalityRefusal("errors.checkInput");
    const already = await prisma.hospitalityGiftCard.findMany({
        where: { batchId: input.batchId },
        select: { id: true },
        orderBy: { id: "asc" },
        take: 500
    });
    if (already.length > 0) return { ids: already.map((c) => c.id) };
    const ids = await prisma.$transaction(async (tx) => {
        const made: string[] = [];
        for (const code of codes as string[]) {
            const card = await tx.hospitalityGiftCard.create({
                data: {
                    venueId: input.venueId,
                    venueIds: input.venueIds,
                    kind: "voucher",
                    codeHash: codeHash(code),
                    last4: gift.last4(code),
                    label: input.label,
                    batchId: input.batchId,
                    recipient: input.recipient,
                    message: input.message,
                    rules: input.rules as Prisma.InputJsonValue,
                    maxUses: input.maxUses,
                    startsOn: input.startsOn,
                    expiresOn: input.expiresOn,
                    byName: actor.name
                },
                select: { id: true }
            });
            made.push(card.id);
        }
        await audit(tx, actor, {
            venueId: input.venueId,
            subjectId: input.batchId,
            kind: "voucher.issue",
            payload: {
                label: input.label,
                count: input.count,
                rules: input.rules,
                maxUses: input.maxUses,
                expiresOn: input.expiresOn
            }
        });
        return made;
    });
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "menu" });
    return { ids };
}

/**
 * A code read at the till: the card, what it can pay for this check, and the
 * reason it cannot be taken here today, if any. A gift card read for a check
 * holds what it will pay of it, so another till cannot spend it meanwhile.
 */
export async function lookUp(
    venueId: string,
    typed: string,
    actor: Actor,
    hold?: { readonly orderId: string; readonly amount: number }
): Promise<{ card: CardView; refusal: gift.Refusal | null }> {
    ownVenue(actor, venueId);
    const { clock } = await venueClock(prisma, venueId);
    const card = await cardByCode(prisma, typed);
    const holds = await holdsOf(prisma, card.id);
    const now = Date.now();
    const free =
        card.kind === "giftCard"
            ? gift.available(card.balance, holds, hold?.orderId ?? null, now)
            : 0;
    let refusal = gift.cardRefusal(card, { venueId, date: clock.date });
    if (!refusal && card.kind === "giftCard" && free <= 0) refusal = "inUse";
    if (!refusal && hold && card.kind === "giftCard") {
        const amount = Math.min(free, hold.amount);
        if (amount > 0) {
            const expiresAt = new Date(now + gift.HOLD_MINUTES * 60_000);
            await prisma.hospitalityGiftCardHold.upsert({
                where: { cardId_orderId: { cardId: card.id, orderId: hold.orderId } },
                create: { cardId: card.id, orderId: hold.orderId, amount, expiresAt },
                update: { amount, expiresAt }
            });
        }
    }
    return { card: view(card, clock.date, free), refusal };
}

async function checkLines(tx: Tx | typeof prisma, orderId: string) {
    const order = await tx.hospitalityOrder.findUnique({
        where: { id: orderId },
        select: {
            id: true,
            venueId: true,
            status: true,
            tableId: true,
            channel: true,
            covers: true,
            voucherId: true,
            lines: {
                where: { setOf: null },
                select: {
                    id: true,
                    productId: true,
                    unitPrice: true,
                    quantity: true,
                    modifiers: true,
                    discount: true,
                    status: true,
                    createdAt: true,
                    promoOff: true,
                    promoName: true
                }
            }
        }
    });
    if (!order) throw new HospitalityRefusal("orders.gone");
    const products = await tx.hospitalityProduct.findMany({
        where: { id: { in: order.lines.flatMap((l) => (l.productId ? [l.productId] : [])) } },
        select: { id: true, categoryId: true }
    });
    const category = new Map(products.map((p) => [p.id, p.categoryId]));
    const lines: PromoLine[] = order.lines.map((l) => ({
        id: l.id,
        productId: l.productId,
        categoryId: l.productId ? (category.get(l.productId) ?? null) : null,
        unitPrice: l.unitPrice,
        quantity: l.quantity,
        modifiers: readModifiers(l.modifiers),
        discount: l.discount,
        status: l.status,
        orderedAt: l.createdAt.getTime()
    }));
    return { order, lines };
}

/**
 * Puts a voucher on an open check, or takes it off (an empty code). Refused
 * with the reason when it cannot apply: the till says why, not just "no". The
 * voucher's use is held for the check until it is paid or lets it go.
 */
export async function setVoucher(
    orderId: string,
    typed: string,
    actor: Actor
): Promise<{ off: number; currency: string }> {
    const { order } = await checkLines(prisma, orderId);
    ownVenue(actor, order.venueId);
    if (!LIVE.includes(order.status)) throw new HospitalityRefusal("orders.closed");
    if (typed.trim() === "") {
        if (!order.voucherId) return { off: 0, currency: "" };
        await prisma.$transaction(async (tx) => {
            await touchOrder(tx, orderId, actor);
            await tx.hospitalityGiftCardHold.deleteMany({
                where: { orderId, cardId: order.voucherId! }
            });
            await tx.hospitalityOrder.update({
                where: { id: orderId },
                data: { voucherId: null },
                select: { id: true }
            });
            await repriceOrder(tx, orderId);
            await audit(tx, actor, {
                venueId: order.venueId,
                orderId,
                subjectId: order.voucherId,
                kind: "voucher.remove"
            });
        });
        publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
        return { off: 0, currency: "" };
    }
    const { clock, currency } = await venueClock(prisma, order.venueId);
    const found = await cardByCode(prisma, typed);
    if (found.kind !== "voucher") refuse("isGiftCard");
    const rules = gift.readRules(found.rules);
    if (!rules) refuse("void");
    const result = await prisma.$transaction(async (tx) => {
        await touchOrder(tx, orderId, actor);
        const card = await lockCard(tx, found.id);
        const refusal = gift.cardRefusal(card, { venueId: order.venueId, date: clock.date });
        if (refusal) refuse(refusal);
        if (gift.voucherHeldElsewhere(card, await holdsOf(tx, card.id), orderId, Date.now()))
            refuse("inUse");
        if (order.voucherId && order.voucherId !== card.id)
            await tx.hospitalityGiftCardHold.deleteMany({
                where: { orderId, cardId: order.voucherId }
            });
        const expiresAt = new Date(Date.now() + gift.HOLD_MINUTES * 60_000);
        await tx.hospitalityGiftCardHold.upsert({
            where: { cardId_orderId: { cardId: card.id, orderId } },
            create: { cardId: card.id, orderId, amount: 0, expiresAt },
            update: { expiresAt }
        });
        await tx.hospitalityOrder.update({
            where: { id: orderId },
            data: { voucherId: card.id },
            select: { id: true }
        });
        await repriceOrder(tx, orderId);
        // Read back as repriced: a line the promotions took carries their name, so what the
        // voucher was weighed against is exactly what pricing used - the voucher it replaces included.
        const name = voucherName(card);
        const priced = await checkLines(tx, orderId);
        const taken = new Set(
            priced.order.lines
                .filter((l) => l.promoName !== "" && l.promoName !== name)
                .map((l) => l.id)
        );
        const trial = gift.voucherDiscount(rules, priced.lines, {
            channel: channelOf(order),
            clock,
            covers: order.covers,
            taken
        });
        if (trial.refusal) refuse(trial.refusal);
        const off = await tx.hospitalityOrderLine.aggregate({
            where: { orderId, promoName: name },
            _sum: { promoOff: true }
        });
        await audit(tx, actor, {
            venueId: order.venueId,
            orderId,
            subjectId: card.id,
            kind: "voucher.apply",
            payload: { last4: card.last4, label: card.label, off: off._sum.promoOff ?? 0 }
        });
        return { off: off._sum.promoOff ?? 0, currency };
    });
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
    return result;
}

/**
 * When a check closes (inside its payment's transaction): the voucher on it
 * is spent if it took anything off, and its hold goes either way.
 */
export async function spendVoucher(
    tx: Tx,
    order: { readonly id: string; readonly venueId: string; readonly voucherId: string | null },
    actor: Actor
): Promise<void> {
    if (!order.voucherId) return;
    const card = await lockCard(tx, order.voucherId);
    await tx.hospitalityGiftCardHold.deleteMany({ where: { orderId: order.id, cardId: card.id } });
    const off = await tx.hospitalityOrderLine.aggregate({
        where: { orderId: order.id, promoName: voucherName(card), status: { not: "void" } },
        _sum: { promoOff: true }
    });
    const amount = off._sum.promoOff ?? 0;
    if (amount <= 0) return;
    // The use is counted only while there is one left: the money is already taken, so a voucher
    // somehow spent twice is put on the record for a manager rather than refusing the payment.
    const counted = await tx.hospitalityGiftCard.updateMany({
        where: { id: card.id, OR: [{ maxUses: 0 }, { uses: { lt: card.maxUses } }] },
        data: { uses: { increment: 1 } }
    });
    await tx.hospitalityGiftCardMove.create({
        data: {
            id: randomUuid(),
            cardId: card.id,
            venueId: order.venueId,
            kind: "use",
            amount: 0,
            balanceAfter: card.balance,
            orderId: order.id,
            reason: String(amount),
            byName: actor.name
        }
    });
    await audit(tx, actor, {
        venueId: order.venueId,
        orderId: order.id,
        subjectId: card.id,
        kind: counted.count ? "voucher.use" : "voucher.overused",
        payload: { last4: card.last4, off: amount }
    });
}

/**
 * A payment with a gift card, inside the payment's transaction: the card must
 * be live here today and hold enough (less what other checks hold), and its
 * balance comes down by the amount. Refused with the reason otherwise.
 */
export async function spendGiftCard(
    tx: Tx,
    p: {
        readonly code: string;
        readonly amount: number;
        readonly paymentId: string;
        readonly orderId: string;
        readonly venueId: string;
        readonly shiftId: string;
    },
    actor: Actor
): Promise<void> {
    const { clock } = await venueClock(tx, p.venueId);
    const found = await cardByCode(tx, p.code);
    if (found.kind !== "giftCard") refuse("isVoucher");
    const card = await lockCard(tx, found.id);
    const refusal = gift.cardRefusal(card, { venueId: p.venueId, date: clock.date });
    if (refusal) refuse(refusal);
    const free = gift.available(card.balance, await holdsOf(tx, card.id), p.orderId, Date.now());
    if (free < p.amount) refuse(free > 0 ? "short" : "inUse");
    const after = card.balance - p.amount;
    await tx.hospitalityGiftCard.update({
        where: { id: card.id },
        data: { balance: after },
        select: { id: true }
    });
    await tx.hospitalityGiftCardMove.create({
        data: {
            id: p.paymentId,
            cardId: card.id,
            venueId: p.venueId,
            kind: "redeem",
            amount: -p.amount,
            balanceAfter: after,
            shiftId: p.shiftId,
            orderId: p.orderId,
            paymentId: p.paymentId,
            byName: actor.name
        }
    });
    // What it held for this check is spent now.
    await tx.hospitalityGiftCardHold.deleteMany({ where: { cardId: card.id, orderId: p.orderId } });
    await audit(tx, actor, {
        venueId: p.venueId,
        orderId: p.orderId,
        shiftId: p.shiftId,
        subjectId: card.id,
        kind: "giftCard.redeem",
        payload: { amount: p.amount, balance: after, last4: card.last4, paymentId: p.paymentId }
    });
}

/**
 * Money given back on a check paid (in part) with gift cards goes back onto
 * those cards, never into the drawer: the latest payment first, never more
 * than each paid less what was already given back to it.
 */
export async function creditGiftCards(
    tx: Tx,
    orderId: string,
    amount: number,
    refundId: string,
    actor: Actor
): Promise<void> {
    if (amount <= 0) return;
    const moves = await tx.hospitalityGiftCardMove.findMany({
        where: { orderId, kind: { in: ["redeem", "refund"] } },
        select: { cardId: true, kind: true, amount: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: 200
    });
    const net = new Map<string, number>();
    for (const m of [...moves].reverse()) net.set(m.cardId, (net.get(m.cardId) ?? 0) - m.amount);
    let left = amount;
    for (const cardId of [
        ...new Set(moves.filter((m) => m.kind === "redeem").map((m) => m.cardId))
    ]) {
        const room = net.get(cardId) ?? 0;
        const back = Math.min(left, room);
        if (back <= 0) continue;
        const card = await lockCard(tx, cardId);
        const after = card.balance + back;
        await tx.hospitalityGiftCard.update({
            where: { id: cardId },
            data: { balance: after },
            select: { id: true }
        });
        await tx.hospitalityGiftCardMove.create({
            data: {
                id: randomUuid(),
                cardId,
                venueId: card.venueId,
                kind: "refund",
                amount: back,
                balanceAfter: after,
                orderId,
                paymentId: refundId,
                byName: actor.name
            }
        });
        left -= back;
        if (left <= 0) break;
    }
}

/** Voids a card: it can no longer be taken, and what it held is written off with the reason. */
export async function voidCard(
    venueId: string,
    id: string,
    reason: string,
    actor: Actor
): Promise<void> {
    await prisma.$transaction(async (tx) => {
        const card = await lockCard(tx, id);
        if (card.venueId !== venueId) throw new HospitalityRefusal("orders.gone");
        if (card.status === "void") return;
        const { balance } = card;
        await tx.hospitalityGiftCard.update({
            where: { id },
            data: { status: "void", voidReason: reason, balance: 0 },
            select: { id: true }
        });
        await tx.hospitalityGiftCardHold.deleteMany({ where: { cardId: id } });
        await tx.hospitalityGiftCardMove.create({
            data: {
                id: randomUuid(),
                cardId: id,
                venueId,
                kind: "void",
                amount: -balance,
                balanceAfter: 0,
                reason,
                byName: actor.name
            }
        });
        await audit(tx, actor, {
            venueId,
            subjectId: id,
            kind: `${card.kind}.void`,
            payload: { reason, balance, last4: card.last4 }
        });
    });
    publishHospitalityChange({ venueId, actorId: actor.id, topic: "cash" });
}

/**
 * A new code for a lost or damaged card: the old one is void, the new one
 * takes over its balance, uses, rules and dates, and each points at the other.
 */
export async function reissue(
    venueId: string,
    id: string,
    reason: string,
    typed: string,
    actor: Actor
): Promise<{ id: string }> {
    const code = gift.readCode(typed);
    if (!code) refuse("typo");
    const next = await prisma.$transaction(async (tx) => {
        const card = await lockCard(tx, id);
        if (card.venueId !== venueId) throw new HospitalityRefusal("orders.gone");
        if (card.replacedBy) return card.replacedBy;
        if (card.status === "void") refuse("void");
        const { balance } = card;
        const made = await tx.hospitalityGiftCard.create({
            data: {
                venueId,
                venueIds: card.venueIds,
                kind: card.kind,
                codeHash: codeHash(code),
                last4: gift.last4(code),
                label: card.label,
                batchId: card.batchId,
                recipient: card.recipient,
                message: card.message,
                loaded: card.loaded,
                balance: card.balance,
                rules: card.rules ?? Prisma.DbNull,
                uses: card.uses,
                maxUses: card.maxUses,
                startsOn: card.startsOn,
                expiresOn: card.expiresOn,
                reissuedFrom: id,
                byName: actor.name
            },
            select: { id: true }
        });
        await tx.hospitalityGiftCard.update({
            where: { id },
            data: { status: "void", voidReason: reason, balance: 0, replacedBy: made.id },
            select: { id: true }
        });
        await tx.hospitalityGiftCardHold.deleteMany({ where: { cardId: id } });
        await tx.hospitalityGiftCardMove.create({
            data: {
                id: randomUuid(),
                cardId: id,
                venueId,
                kind: "reissue",
                amount: -balance,
                balanceAfter: 0,
                reason,
                byName: actor.name
            }
        });
        await tx.hospitalityGiftCardMove.create({
            data: {
                id: randomUuid(),
                cardId: made.id,
                venueId,
                kind: "reissue",
                amount: balance,
                balanceAfter: balance,
                reason,
                byName: actor.name
            }
        });
        await audit(tx, actor, {
            venueId,
            subjectId: id,
            kind: `${card.kind}.reissue`,
            payload: { reason, to: made.id, balance, last4: card.last4, newLast4: gift.last4(code) }
        });
        return made.id;
    });
    publishHospitalityChange({ venueId, actorId: actor.id, topic: "cash" });
    return { id: next };
}

const PAGE = 50;

/** A page of a venue's cards, newest first, searchable by last characters, recipient or campaign. */
export async function listCards(
    input: gift.CardListInput
): Promise<{ cards: CardView[]; next: string | null }> {
    const { clock } = await venueClock(prisma, input.venueId);
    const today = clock.date;
    const search = input.search;
    const where: Prisma.HospitalityGiftCardWhereInput = {
        venueId: input.venueId,
        kind: input.kind,
        ...(input.cursor ? { id: { lt: input.cursor } } : {}),
        ...(search
            ? {
                  OR: [
                      { last4: search.toUpperCase().replace(/[\s-]/g, "").slice(-4) },
                      { recipient: { contains: search, mode: "insensitive" } },
                      { label: { contains: search, mode: "insensitive" } }
                  ]
              }
            : {}),
        ...(input.status === "void" ? { status: "void" } : {}),
        ...(input.status === "expired" ? { status: "active", expiresOn: { lt: today } } : {}),
        ...(input.status === "live"
            ? {
                  status: "active",
                  OR: [{ expiresOn: null }, { expiresOn: { gte: today } }],
                  ...(input.kind === "giftCard" ? { balance: { gt: 0 } } : {})
              }
            : {}),
        ...(input.status === "spent"
            ? {
                  status: "active",
                  ...(input.kind === "giftCard" ? { balance: 0 } : { maxUses: { gt: 0 } })
              }
            : {})
    };
    // A search and the "live" filter both use OR: the search is folded in with AND so neither is lost.
    if (search && input.status === "live") {
        const { OR: live, ...rest } = where;
        where.OR = undefined;
        Object.assign(where, rest, {
            AND: [
                { OR: live },
                {
                    OR: [
                        { last4: search.toUpperCase().slice(-4) },
                        { recipient: { contains: search, mode: "insensitive" } },
                        { label: { contains: search, mode: "insensitive" } }
                    ]
                }
            ]
        });
    }
    const rows = await prisma.hospitalityGiftCard.findMany({
        where,
        select: CARD_SELECT,
        orderBy: { id: "desc" },
        take: PAGE + 1
    });
    const page = rows
        .slice(0, PAGE)
        .filter((c) => input.status !== "spent" || gift.cardStatus(c, today) === "spent");
    return {
        cards: page.map((c) => view(c, today, c.balance)),
        next: rows.length > PAGE ? (rows[PAGE - 1]?.id ?? null) : null
    };
}

export interface CardMove {
    readonly id: string;
    readonly kind: string;
    readonly amount: number;
    readonly balanceAfter: number;
    readonly method: string;
    readonly orderId: string | null;
    readonly ticketNo: string | null;
    readonly reason: string;
    readonly byName: string;
    readonly at: string;
}

/** One card and its history, newest first. */
export async function cardDetail(
    venueId: string,
    id: string
): Promise<{ card: CardView; moves: CardMove[] }> {
    const { clock } = await venueClock(prisma, venueId);
    const card = await prisma.hospitalityGiftCard.findUnique({
        where: { id },
        select: CARD_SELECT
    });
    if (!card || card.venueId !== venueId) throw new HospitalityRefusal("orders.gone");
    const moves = await prisma.hospitalityGiftCardMove.findMany({
        where: { cardId: id },
        orderBy: { createdAt: "desc" },
        take: 200
    });
    const orders = await prisma.hospitalityOrder.findMany({
        where: { id: { in: moves.flatMap((m) => (m.orderId ? [m.orderId] : [])) } },
        select: { id: true, ticketNo: true }
    });
    const ticket = new Map(orders.map((o) => [o.id, o.ticketNo]));
    return {
        card: view(card, clock.date, card.balance),
        moves: moves.map((m) => ({
            id: m.id,
            kind: m.kind,
            amount: m.amount,
            balanceAfter: m.balanceAfter,
            method: m.method,
            orderId: m.orderId,
            ticketNo: m.orderId ? (ticket.get(m.orderId) ?? null) : null,
            reason: m.reason,
            byName: m.byName,
            at: m.createdAt.toISOString()
        }))
    };
}

export interface GiftReport extends gift.Liability {
    /** Gift cards sold and topped up, and spent, over the last 30 days. */
    readonly sold30: number;
    readonly redeemed30: number;
    readonly vouchersLive: number;
}

/** What the venue owes on its gift cards today, and the last month's flow. */
export async function giftReport(venueId: string): Promise<GiftReport> {
    const { clock } = await venueClock(prisma, venueId);
    const today = clock.date;
    const since = new Date(Date.now() - 30 * 86_400_000);
    const [owed, lapsed, flow, vouchersLive] = await Promise.all([
        prisma.hospitalityGiftCard.aggregate({
            where: {
                venueId,
                kind: "giftCard",
                status: "active",
                balance: { gt: 0 },
                OR: [{ expiresOn: null }, { expiresOn: { gte: today } }]
            },
            _sum: { balance: true },
            _count: true
        }),
        prisma.hospitalityGiftCard.aggregate({
            where: {
                venueId,
                kind: "giftCard",
                status: "active",
                balance: { gt: 0 },
                expiresOn: { lt: today }
            },
            _sum: { balance: true },
            _count: true
        }),
        prisma.hospitalityGiftCardMove.groupBy({
            by: ["kind"],
            where: {
                venueId,
                createdAt: { gte: since },
                kind: { in: ["issue", "topUp", "redeem", "refund"] }
            },
            _sum: { amount: true }
        }),
        prisma.hospitalityGiftCard.count({
            where: {
                venueId,
                kind: "voucher",
                status: "active",
                OR: [{ expiresOn: null }, { expiresOn: { gte: today } }]
            }
        })
    ]);
    const sum = (kind: string) => flow.find((f) => f.kind === kind)?._sum.amount ?? 0;
    return {
        outstanding: owed._sum.balance ?? 0,
        live: owed._count,
        expired: lapsed._sum.balance ?? 0,
        expiredCards: lapsed._count,
        sold30: sum("issue") + sum("topUp"),
        redeemed30: -(sum("redeem") + sum("refund")),
        vouchersLive
    };
}

/** Gift cards sold and topped up in a shift, per way they were paid: money in the till that is not a sale. */
export async function shiftGiftSales(
    shiftId: string
): Promise<Array<{ method: string; amount: number }>> {
    const rows = await prisma.hospitalityGiftCardMove.groupBy({
        by: ["method"],
        where: { shiftId, kind: { in: ["issue", "topUp"] } },
        _sum: { amount: true }
    });
    return rows
        .map((r) => ({ method: r.method, amount: r._sum.amount ?? 0 }))
        .filter((r) => r.amount > 0);
}
