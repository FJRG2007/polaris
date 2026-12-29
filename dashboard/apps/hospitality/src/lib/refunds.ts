/**
 * After the check is paid: money given back, a check reopened, a table that
 * left without paying. Each needs a reason and a manager (`approve`), each is
 * in the audit trail, and none edits what was paid - the database refuses
 * that. A refund is a row of its own in the shift it was given in, so the Z of
 * that shift subtracts it (cash refunds from the drawer too); a check paid in
 * a closed shift is corrected the same way, in today's shift. Reopening gives
 * back everything left on the check and copies its lines onto a new one (or
 * onto the check already open at that table), which is charged as any other.
 * Money given back on a check that has a full invoice gets a rectifying
 * invoice in the same transaction (lib/invoices).
 *
 * Server-only.
 */

import { releaseVoucher, holdVoucher } from "./gift-cards";
import { hospitalityT } from "./i18n";
import { discountOf, type Discount } from "../model/pricing";
import { moveToReopened } from "./delivery";
import { carryOver, subtotalOf } from "./carry-over";
import { leaveTable } from "./rooms";
import { openShift } from "./till";
import { rectifyRefund } from "./invoices";
import { readDiscount } from "./orders";
import { randomUUID } from "node:crypto";
import { Prisma, prisma } from "@polaris/db";
import { HospitalityRefusal } from "./outcome";
import { publishHospitalityChange } from "./live";
import { tellManagers } from "./manager-alerts";
import { printRefundQuietly, type PrintOutcome } from "./printing";
import { offlineApproval, type Approve, type OfflineApproval } from "./approval";
import { lineTotal, orderTotals, allocate } from "../model/pricing";
import { audit, LIVE, ownVenue, STANDING, touchOrder, type Actor, holdShift } from "./audit";
import { refundable, refundedLines, refundProblem, type Refundable } from "../model/refunds";
import { tenderRules, venueTenders } from "./tenders";
import { takeStock } from "./stock";
import { creditGiftCards } from "./gift-cards";
import { reverseOnRefund, undoOnReopen } from "./loyalty";
import { SET_STATUS } from "../model/set-menus";
import type { RefundInput, ReopenInput, WalkOutInput } from "../model/till-schemas";

/**
 * Each line's part of what the check was charged: the order's discount, the
 * service charge and tax added on top shared over the lines, to the cent.
 */
function shares(order: Pick<CheckRow, "lines" | "total">) {
    const lines = linesOf(order);
    const parts = allocate(order.total, lines.map(lineTotal));
    return lines.map((l, i) => ({ ...l, share: parts[i] ?? 0 }));
}

export interface PaidCheck {
    readonly id: string;
    readonly ticketNo: string | null;
    /** paid, or walkout. */
    readonly status: string;
    /** The table's name, or the order's own label. */
    readonly place: string;
    readonly total: number;
    readonly closedAt: string | null;
    readonly lines: ReadonlyArray<{
        id: string;
        name: string;
        quantity: number;
        total: number;
        refunded: boolean;
    }>;
    /** What is still there to give back, per method (the way it goes back), with its tip. */
    readonly refundable: readonly Refundable[];
    readonly refunded: number;
    /** The check it was reopened into, when it was. */
    readonly reopenedTo: string | null;
    /** The number of its full invoice, when it has one (lib/invoices). Missing on a cached copy. */
    readonly invoiceNo?: string | null;
}

const CHECK_INCLUDE = {
    lines: { where: { status: { not: "void" } }, orderBy: { createdAt: "asc" } },
    // A payment voided while the check was open was never money on it, and neither was its void.
    payments: {
        where: STANDING,
        select: { method: true, amount: true, rounding: true, accountId: true, tip: true }
    },
    refunds: {
        where: { kind: { not: "void" } },
        select: { method: true, amount: true, lineIds: true, accountId: true, tip: true }
    }
} satisfies Prisma.HospitalityOrderInclude;

type CheckRow = Prisma.HospitalityOrderGetPayload<{ include: typeof CHECK_INCLUDE }>;

function linesOf(order: Pick<CheckRow, "lines">) {
    return order.lines.map((l) => ({
        ...l,
        modifiers: Array.isArray(l.modifiers) ? (l.modifiers as never) : [],
        discount: readDiscount(l.discount)
    }));
}

/**
 * The checks closed in the shift that is open now, newest first - or, with a
 * ticket number, that one check from any day (a correction after the Z).
 */
export async function readPaidChecks(venueId: string, ticketNo?: string): Promise<PaidCheck[]> {
    const shift = ticketNo ? null : await openShift(venueId);
    if (!ticketNo && !shift) return [];
    const orders = await prisma.hospitalityOrder.findMany({
        where: ticketNo
            ? { venueId, ticketNo }
            : { venueId, shiftId: shift!.id, status: { in: ["paid", "walkout"] } },
        orderBy: { closedAt: "desc" },
        include: CHECK_INCLUDE,
        take: 200
    });
    const [tables, reopened, tenders, invoiced] = await Promise.all([
        prisma.hospitalityTable.findMany({
            where: { id: { in: orders.flatMap((o) => (o.tableId ? [o.tableId] : [])) } },
            select: { id: true, name: true }
        }),
        prisma.hospitalityOrder.findMany({
            where: { reopenedFrom: { in: orders.map((o) => o.id) } },
            select: { id: true, reopenedFrom: true }
        }),
        venueTenders(venueId),
        prisma.hospitalityInvoice.findMany({
            where: { orderId: { in: orders.map((o) => o.id) }, kind: "full" },
            select: { orderId: true, number: true }
        })
    ]);
    const invoiceNo = new Map(invoiced.map((i) => [i.orderId, i.number]));
    const { as } = tenderRules(tenders);
    const names = new Map(tables.map((t) => [t.id, t.name]));
    const reopenedTo = new Map(reopened.map((o) => [o.reopenedFrom, o.id]));
    return orders.map((o) => {
        const done = refundedLines(o.refunds);
        return {
            id: o.id,
            ticketNo: o.ticketNo,
            status: o.status,
            place: (o.tableId && names.get(o.tableId)) || o.label,
            total: o.total,
            closedAt: o.closedAt?.toISOString() ?? null,
            lines: shares(o).map((l) => ({
                id: l.id,
                name: l.name,
                quantity: l.quantity,
                total: l.share,
                refunded: done.has(l.id)
            })),
            refundable: o.status === "paid" ? refundable(o.payments, o.refunds, as) : [],
            refunded: o.refunds.reduce((s, r) => s + r.amount + r.tip, 0),
            reopenedTo: reopenedTo.get(o.id) ?? null,
            invoiceNo: invoiceNo.get(o.id) ?? null
        };
    });
}

async function paidCheck(orderId: string, actor: Actor) {
    const order = await prisma.hospitalityOrder.findUnique({
        where: { id: orderId },
        select: { id: true, venueId: true, status: true }
    });
    if (!order) throw new HospitalityRefusal("orders.gone");
    ownVenue(actor, order.venueId);
    if (order.status !== "paid") throw new HospitalityRefusal("refund.notPaid");
    return order;
}

/** The row lock on a paid check (its version is the one thing the database lets change). */
async function lockPaid(
    tx: Prisma.TransactionClient,
    orderId: string,
    actor: Actor
): Promise<CheckRow> {
    const done = await tx.hospitalityOrder.updateMany({
        where: { id: orderId, status: "paid" },
        data: { version: { increment: 1 }, updatedByName: actor.name }
    });
    if (done.count === 0) throw new HospitalityRefusal("refund.notPaid");
    return tx.hospitalityOrder.findUniqueOrThrow({
        where: { id: orderId },
        include: CHECK_INCLUDE
    });
}

function by(approval: OfflineApproval, actor: Actor, offlineAt: number | undefined) {
    const approvedBy = approval.approvedBy;
    return {
        approvedById: approvedBy?.via === "account" ? approvedBy.id : null,
        approvedByName: approvedBy?.name ?? "",
        byId: actor.device ? null : actor.id,
        byName: actor.name,
        confirmation: approval.confirmation,
        // A device clock ahead of the server's is not believed.
        offlineAt: offlineAt === undefined ? null : new Date(Math.min(offlineAt, Date.now()))
    };
}

function approvedPayload(approval: OfflineApproval, offlineAt: number | undefined) {
    const a = approval.approvedBy;
    return {
        approvedBy: a ? { id: a.id, name: a.name, via: a.via } : null,
        confirmation: approval.confirmation,
        offline: offlineAt !== undefined
    };
}

/**
 * A step taken offline that the server refused outright (already refunded on
 * another till, the shift gone): it cannot be applied, but it happened at the
 * counter, so it goes on the record for the managers and on the shift report.
 */
async function offlineRefused<T>(
    actor: Actor,
    venueId: string,
    offlineAt: number | undefined,
    step: {
        kind: "refund" | "reopen";
        orderId: string;
        id: string;
        amount: number | null;
        reason: string;
        payload: object;
    },
    run: () => Promise<T>
): Promise<T> {
    try {
        return await run();
    } catch (caught) {
        if (offlineAt === undefined || !(caught instanceof HospitalityRefusal)) throw caught;
        const shift = await openShift(venueId);
        await audit(prisma, actor, {
            venueId,
            orderId: step.orderId,
            shiftId: shift?.id ?? null,
            kind: "offline.refused",
            payload: { step: step.kind, refusal: caught.key, offlineAt, ...step.payload }
        });
        await tellManagers({
            venueId,
            orderId: step.orderId,
            step: step.kind,
            outcome: "refused",
            amount: step.amount,
            by: actor.name,
            reason: step.reason,
            refusal: caught.key,
            stepId: step.id
        });
        throw caught;
    }
}

/** Money given back on a paid check. Answers what is left to give back on it. */
/** What is left to give back, and whether the slip printed (null: not this time - a retry, or the printer layer failed). */
export type RefundDone = { left: number; printed: PrintOutcome | null };

export async function refund(
    input: RefundInput,
    actor: Actor,
    approve: Approve
): Promise<RefundDone> {
    const head = await paidCheck(input.orderId, actor);
    const { pin: _pin, ...step } = input;
    return offlineRefused(
        actor,
        head.venueId,
        input.offlineAt,
        {
            kind: "refund",
            orderId: input.orderId,
            id: input.id,
            amount: input.amount,
            reason: input.reason,
            payload: step
        },
        () => refundPaid(input, head.venueId, actor, approve)
    );
}

async function refundPaid(
    input: RefundInput,
    venueId: string,
    actor: Actor,
    approve: Approve
): Promise<RefundDone> {
    const head = { venueId };
    const { as } = tenderRules(await venueTenders(venueId));
    const left = async () => {
        const now = await prisma.hospitalityOrder.findUniqueOrThrow({
            where: { id: input.orderId },
            include: CHECK_INCLUDE
        });
        return {
            left: refundable(now.payments, now.refunds, as).reduce((s, r) => s + r.amount, 0),
            printed: null
        };
    };
    // A retry of a refund already given changes nothing.
    if (
        await prisma.hospitalityRefund.findUnique({ where: { id: input.id }, select: { id: true } })
    )
        return left();
    const shift = await openShift(head.venueId);
    if (!shift) throw new HospitalityRefusal("till.noShift");
    const approval = await offlineApproval(approve, head.venueId, input.offlineAt);
    const result = await prisma.$transaction(async (tx) => {
        const order = await lockPaid(tx, input.orderId, actor);
        if (
            await tx.hospitalityRefund.findUnique({ where: { id: input.id }, select: { id: true } })
        )
            return null;
        const problem = refundProblem({
            method: input.method,
            accountId: input.accountId,
            amount: input.amount,
            tip: input.tip,
            lineIds: input.lineIds,
            lines: shares(order).map((l) => ({ id: l.id, total: l.share })),
            payments: order.payments,
            refunds: order.refunds,
            as
        });
        if (problem) throw new HospitalityRefusal(problem);
        await holdShift(tx, shift.id);
        await tx.hospitalityRefund.create({
            data: {
                id: input.id,
                orderId: order.id,
                shiftId: shift.id,
                kind: "refund",
                method: input.method,
                accountId: input.accountId,
                amount: input.amount,
                tip: input.tip,
                lineIds: input.lineIds,
                reason: input.reason,
                ...by(approval, actor, input.offlineAt)
            }
        });
        // Money paid with a gift card goes back onto the card.
        if (input.method === "giftCard")
            await creditGiftCards(tx, order.id, input.amount, input.id, actor);
        // A check with a full invoice gets its rectifying invoice with the refund, never one without the other.
        await rectifyRefund(
            tx,
            {
                orderId: order.id,
                refundId: input.id,
                given: input.amount,
                lineIds: input.lineIds,
                lines: linesOf(order)
            },
            actor
        );
        await audit(tx, actor, {
            venueId: order.venueId,
            orderId: order.id,
            shiftId: shift.id,
            subjectId: input.id,
            kind: "order.refund",
            payload: {
                method: input.method,
                amount: input.amount,
                tip: input.tip,
                lineIds: input.lineIds,
                reason: input.reason,
                note: input.note,
                ticketNo: order.ticketNo,
                ...approvedPayload(approval, input.offlineAt)
            }
        });
        if (approval.confirmation === "unconfirmed") {
            await audit(tx, actor, {
                venueId: order.venueId,
                orderId: order.id,
                shiftId: shift.id,
                subjectId: input.id,
                kind: "approval.unconfirmed",
                payload: {
                    step: "refund",
                    amount: input.amount,
                    method: input.method,
                    reason: input.reason,
                    offlineAt: input.offlineAt
                }
            });
        }
        // The customer's card gives back its share of what the check earned.
        const refunded = order.refunds.reduce((sum, r) => sum + r.amount, 0) + input.amount;
        if (order.customerId)
            await reverseOnRefund(
                tx,
                { id: order.id, venueId: order.venueId, total: order.total },
                input.id,
                refunded,
                actor
            );
        return {
            left: refundable(
                order.payments,
                [
                    ...order.refunds,
                    {
                        method: input.method,
                        amount: input.amount,
                        accountId: input.accountId,
                        tip: input.tip
                    }
                ],
                as
            ).reduce((s, r) => s + r.amount, 0)
        };
    });
    publishHospitalityChange({ venueId: head.venueId, actorId: actor.id, topic: "cash" });
    if (result && approval.confirmation === "unconfirmed") {
        await tellManagers({
            venueId: head.venueId,
            orderId: input.orderId,
            step: "refund",
            outcome: "unconfirmed",
            amount: input.amount,
            by: actor.name,
            reason: input.reason,
            stepId: input.id
        });
    }
    if (!result) return left();
    return { left: result.left, printed: await printRefundQuietly(input.id, actor) };
}

/** What was given back as money beyond what the items given back were charged at. */
function creditOf(order: CheckRow): number {
    const done = refundedLines(order.refunds);
    const back = order.refunds.reduce((sum, r) => sum + r.amount, 0);
    const lines = shares(order).reduce((sum, l) => sum + (done.has(l.id) ? l.share : 0), 0);
    return Math.max(0, back - lines);
}

/** The check's discount for the lines that stay: an amount off loses the part that came off the others. */
function discountKept(order: CheckRow, kept: ReadonlyArray<{ id: string }>): Discount | null {
    // A points reward is restored instead: the new check may be rewarded again.
    const discount = order.rewardKind === "points" ? null : readDiscount(order.discount);
    if (!discount || discount.kind !== "amount" || kept.length === order.lines.length) return discount;
    const all = linesOf(order);
    const off = allocate(discountOf(subtotalOf(all), discount), all.map(lineTotal));
    const stays = new Set(kept.map((l) => l.id));
    const value = order.lines.reduce((sum, l, i) => sum + (stays.has(l.id) ? (off[i] ?? 0) : 0), 0);
    return value > 0 ? { ...discount, value } : null;
}

/** The discount that takes `credit` off what the lines come to with `discount`. */
function withCredit(
    lines: ReadonlyArray<unknown>,
    discount: Discount | null,
    credit: number,
    order: { taxIncluded: boolean; serviceBp: number },
    reason: string
): Discount | null {
    if (credit <= 0) return discount;
    // Lines as stored by this app's own writes; orderTotals reads the fields it needs.
    const priced = lines as Parameters<typeof orderTotals>[0];
    const totalWith = (value: number) =>
        orderTotals(priced, { kind: "amount", value, reason }, order.taxIncluded, order.serviceBp).total;
    const subtotal = subtotalOf(lines);
    const before = discountOf(subtotal, discount);
    const want = Math.max(0, totalWith(before) - credit);
    // The smallest amount off that reaches it: the service charge and a tax on top follow the discount.
    let low = before;
    let high = subtotal;
    while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (totalWith(middle) <= want) high = middle;
        else low = middle + 1;
    }
    return { kind: "amount", value: low, reason: [discount?.reason, reason].filter(Boolean).join(", ") };
}

/**
 * Opens a paid check again: what is left of its money is given back (one
 * refund per method, kind "reopen") and its lines, less any already given
 * back, go onto `newOrderId` - or onto the check open at that table now. A
 * check reopens once; asking again answers the check it went to.
 */
export async function reopenOrder(
    input: ReopenInput,
    actor: Actor,
    approve: Approve
): Promise<{ orderId: string }> {
    const head = await paidCheck(input.orderId, actor);
    const { pin: _pin, ...step } = input;
    return offlineRefused(
        actor,
        head.venueId,
        input.offlineAt,
        {
            kind: "reopen",
            orderId: input.orderId,
            id: `reopen:${input.orderId}`,
            amount: null,
            reason: input.reason,
            payload: step
        },
        () => reopenPaid(input, head.venueId, actor, approve)
    );
}

async function reopenPaid(
    input: ReopenInput,
    venueId: string,
    actor: Actor,
    approve: Approve
): Promise<{ orderId: string }> {
    const head = { venueId };
    const already = await prisma.hospitalityOrder.findFirst({
        where: { reopenedFrom: input.orderId },
        select: { id: true }
    });
    if (already) return { orderId: already.id };
    const shift = await openShift(head.venueId);
    if (!shift) throw new HospitalityRefusal("till.noShift");
    const approval = await offlineApproval(approve, head.venueId, input.offlineAt);
    const { as } = tenderRules(await venueTenders(venueId));
    const { orderId, given } = await prisma.$transaction(
        async (tx): Promise<{ orderId: string; given: number | null }> => {
            const order = await lockPaid(tx, input.orderId, actor);
            const again = await tx.hospitalityOrder.findFirst({
                where: { reopenedFrom: order.id },
                select: { id: true }
            });
            if (again) return { orderId: again.id, given: null };
            // Everything left goes back, the tips with it: the check is charged again, tip and all.
            const back = refundable(order.payments, order.refunds, as);
            if (back.length > 0) {
                const rows = back.map((r) => ({
                    id: randomUUID(),
                    orderId: order.id,
                    shiftId: shift.id,
                    kind: "reopen",
                    method: r.method,
                    accountId: r.accountId,
                    amount: Math.max(0, r.amount),
                    tip: Math.max(0, r.tip),
                    lineIds: [],
                    reason: input.reason,
                    ...by(approval, actor, input.offlineAt)
                }));
                await holdShift(tx, shift.id);
                await tx.hospitalityRefund.createMany({ data: rows });
                for (const r of rows)
                    if (r.method === "giftCard")
                        await creditGiftCards(tx, order.id, r.amount, r.id, actor);
                // Everything left goes back: a full invoice on the check is rectified for all of it at once.
                const [first] = rows;
                if (first)
                    await rectifyRefund(
                        tx,
                        {
                            orderId: order.id,
                            refundId: first.id,
                            given: rows.reduce((s, r) => s + r.amount, 0),
                            lineIds: [],
                            lines: linesOf(order)
                        },
                        actor
                    );
            }
            // The customer's card: what it earned goes back and the reward it spent is restored,
            // so the reward's discount is not copied (the new check may be rewarded again).
            if (order.customerId) await undoOnReopen(tx, order, actor);
            await releaseVoucher(tx, order, actor);
            const rewardLine = order.rewardKind === "stamps" ? order.rewardLineId : null;
            const done = refundedLines(order.refunds);
            // A set menu's dishes go back with it, and not without it (they cost nothing of their own).
            const kept = order.lines.filter((l) => !done.has(l.id));
            const lines = kept.filter((l) => !l.setOf || kept.some((x) => x.id === l.setOf));
            const open = order.tableId
                ? await tx.hospitalityOrder.findFirst({
                      where: { tableId: order.tableId, status: { in: LIVE } },
                      select: { id: true }
                  })
                : null;
            const copies = lines.map((l) => (l.id === rewardLine ? { ...l, discount: null } : l));
            // The same discount, less the part that came off items already given back,
            // plus what was already given back as an amount: it is never charged again.
            const credit = creditOf(order);
            const reason = credit > 0 ? (await hospitalityT())("refund.credit") : "";
            const discount = withCredit(copies, discountKept(order, lines), credit, order, reason);
            // The table has a check of its own already: the lines join it, so one table is one check.
            const target = open?.id ?? input.newOrderId;
            if (open) {
                await touchOrder(tx, open.id, actor);
                await carryOver(
                    tx,
                    {
                        discount,
                        subtotal: subtotalOf(copies),
                        customerId: order.customerId,
                        rewardKind: "",
                        rewardUnits: 0,
                        rewardLineId: null,
                        voucherId: order.voucherId,
                        promoCode: order.promoCode ?? "",
                        promoIds: order.promoIds ?? [],
                        note: order.note ?? ""
                    },
                    open.id
                );
            } else {
                await tx.hospitalityOrder.create({
                    data: {
                        id: input.newOrderId,
                        venueId: order.venueId,
                        tableId: order.tableId,
                        areaId: order.areaId,
                        label: order.label,
                        covers: order.covers,
                        waiterId: order.waiterId,
                        waiterName: order.waiterName,
                        staffId: order.staffId,
                        discount: discount ? ({ ...discount } as Prisma.InputJsonValue) : Prisma.DbNull,
                        channel: order.channel ?? "",
                        voucherId: order.voucherId,
                        // The number it was called by, already collected: it is not called again.
                        pickupNo: order.pickupNo,
                        readyAt: order.readyAt,
                        collectedAt: order.collectedAt,
                        customerId: order.customerId,
                        note: order.note,
                        noteTarget: order.noteTarget,
                        allergies: order.allergies,
                        // The service charge and the offers it had, so it totals what it totaled.
                        serviceBp: order.serviceBp,
                        promoCode: order.promoCode,
                        promoIds: order.promoIds,
                        taxIncluded: order.taxIncluded,
                        updatedByName: actor.name,
                        reopenedFrom: order.id
                    }
                });
                if (order.tableId)
                    await tx.hospitalityTable.updateMany({
                        where: { id: order.tableId, dirtySince: { not: null } },
                        data: { dirtySince: null }
                    });
            }
            if (order.voucherId) await holdVoucher(tx, order.voucherId, target);
            if (lines.length > 0) {
                // New ids, the set menus' dishes still tied to their set menu under its new id.
                const fresh = new Map(lines.map((l) => [l.id, randomUUID()]));
                await tx.hospitalityOrderLine.createMany({
                    data: lines.map((l) => ({
                        id: fresh.get(l.id) ?? randomUUID(),
                        orderId: target,
                        productId: l.productId,
                        name: l.name,
                        unitPrice: l.unitPrice,
                        taxRateBp: l.taxRateBp,
                        quantity: l.quantity,
                        modifiers: (l.modifiers as Prisma.InputJsonValue | null) ?? Prisma.DbNull,
                        note: l.note,
                        course: l.course,
                        seat: l.seat,
                        station: l.station,
                        discount:
                            l.id === rewardLine
                                ? Prisma.DbNull
                                : ((l.discount as Prisma.InputJsonValue | null) ?? Prisma.DbNull),
                        // Charged again as it was charged: the area surcharge and the offers with it.
                        surcharge: l.surcharge,
                        promoOff: l.promoOff,
                        promoName: l.promoName,
                        // When it was ordered, so a later change to this check keeps its happy hour.
                        createdAt: l.createdAt,
                        held: l.held,
                        round: l.round,
                        remakeOf: l.remakeOf ? (fresh.get(l.remakeOf) ?? l.remakeOf) : null,
                        servedAt: l.servedAt,
                        // Already made: it never goes back to the kitchen. A set menu's own line stays one.
                        status:
                            l.status === "pending" || l.status === SET_STATUS ? l.status : "served",
                        setOf: l.setOf ? (fresh.get(l.setOf) ?? null) : null,
                        setName: l.setName,
                        byName: l.byName,
                        sentAt: l.sentAt,
                        readyAt: l.readyAt,
                        // Its stock left with the check it came from: charging it again takes none.
                        stockAt: l.stockAt
                    }))
                });
                if (!open && order.channel === "delivery") await moveToReopened(tx, order.id, target, fresh);
            }
            const payload = {
                reason: input.reason,
                note: input.note,
                ticketNo: order.ticketNo,
                refunded: back,
                lines: lines.length,
                ...approvedPayload(approval, input.offlineAt)
            };
            await audit(tx, actor, {
                venueId: order.venueId,
                orderId: order.id,
                shiftId: shift.id,
                kind: "order.reopen",
                payload: { ...payload, to: target }
            });
            if (target !== order.id)
                await audit(tx, actor, {
                    venueId: order.venueId,
                    orderId: target,
                    shiftId: shift.id,
                    kind: "order.reopened",
                    payload: { ...payload, from: order.id }
                });
            if (approval.confirmation === "unconfirmed") {
                await audit(tx, actor, {
                    venueId: order.venueId,
                    orderId: order.id,
                    shiftId: shift.id,
                    kind: "approval.unconfirmed",
                    payload: {
                        step: "reopen",
                        refunded: back,
                        reason: input.reason,
                        offlineAt: input.offlineAt
                    }
                });
            }
            return {
                orderId: target,
                given: back.reduce((sum, r) => sum + Math.max(0, r.amount) + Math.max(0, r.tip), 0)
            };
        }
    );
    publishHospitalityChange({ venueId: head.venueId, actorId: actor.id, topic: "orders" });
    publishHospitalityChange({ venueId: head.venueId, actorId: actor.id, topic: "cash" });
    if (given !== null && approval.confirmation === "unconfirmed") {
        await tellManagers({
            venueId: head.venueId,
            orderId: input.orderId,
            step: "reopen",
            outcome: "unconfirmed",
            amount: given,
            by: actor.name,
            reason: input.reason,
            stepId: `reopen:${input.orderId}`
        });
    }
    return { orderId };
}

/**
 * A table that left without paying: the check closes as a walk-out with its
 * total stored, what was paid stays paid, and the rest is a loss on the Z.
 */
export async function walkOut(
    input: WalkOutInput,
    actor: Actor,
    approve: Approve
): Promise<{ lost: number }> {
    const head = await prisma.hospitalityOrder.findUnique({
        where: { id: input.orderId },
        select: {
            id: true,
            venueId: true,
            status: true,
            total: true,
            payments: { where: STANDING, select: { amount: true, rounding: true } }
        }
    });
    if (!head) throw new HospitalityRefusal("orders.gone");
    ownVenue(actor, head.venueId);
    if (head.status === "walkout")
        return {
            lost: Math.max(
                0,
                head.total - head.payments.reduce((s, p) => s + p.amount + p.rounding, 0)
            )
        };
    if (!LIVE.includes(head.status)) throw new HospitalityRefusal("orders.closed");
    const shift = await openShift(head.venueId);
    if (!shift) throw new HospitalityRefusal("till.noShift");
    const approvedBy = await approve(head.venueId);
    const venue = await prisma.hospitalityVenue.findUnique({
        where: { id: head.venueId },
        select: { freeAfterPaying: true }
    });
    const lost = await prisma.$transaction(async (tx) => {
        await touchOrder(tx, head.id, actor, input.version);
        const order = await tx.hospitalityOrder.findUniqueOrThrow({
            where: { id: head.id },
            include: {
                lines: true,
                payments: { where: STANDING, select: { amount: true, rounding: true } }
            }
        });
        const lines = linesOf(order);
        const totals = orderTotals(
            lines,
            readDiscount(order.discount),
            order.taxIncluded,
            order.serviceBp
        );
        if (lines.every((l) => l.status === "void")) throw new HospitalityRefusal("walkout.empty");
        const paid = order.payments.reduce((s, p) => s + p.amount + p.rounding, 0);
        const left = Math.max(0, totals.total - paid);
        await tx.hospitalityOrder.update({
            where: { id: order.id },
            data: {
                status: "walkout",
                total: totals.total,
                shiftId: shift.id,
                closedAt: new Date()
            }
        });
        await leaveTable(tx, order.tableId, venue?.freeAfterPaying);
        await audit(tx, actor, {
            venueId: order.venueId,
            orderId: order.id,
            shiftId: shift.id,
            kind: "order.walkout",
            payload: {
                reason: input.reason,
                total: totals.total,
                paid,
                lost: left,
                approvedBy: { id: approvedBy.id, name: approvedBy.name, via: approvedBy.via }
            }
        });
        return left;
    });
    publishHospitalityChange({ venueId: head.venueId, actorId: actor.id, topic: "orders" });
    publishHospitalityChange({ venueId: head.venueId, actorId: actor.id, topic: "cash" });
    // Eaten all the same: what was never sent takes its stock now (lib/stock).
    await takeStock(head.venueId, { orderId: head.id }, actor);
    return { lost };
}
