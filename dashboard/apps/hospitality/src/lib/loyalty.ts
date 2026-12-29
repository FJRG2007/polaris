/**
 * A venue group's loyalty program on the server: its settings, a customer's
 * balance, a reward put on a check, and the ledger moves a payment, a refund
 * and a reopen make.
 *
 * A reward goes through the check's own discounts, never beside them: points
 * are the order's discount, a stamp card's free item is that line's discount,
 * so every total, ticket and report already counts it. A check holds one
 * reward, and only while nothing on it has been paid. What it spends is held
 * off the balance while the check is open and written to the ledger in the
 * payment that closes it; a voided check simply stops holding it.
 *
 * Every move is a ledger row with a key of its own (`earn:<orderId>`,
 * `reverse:<refundId>`...), so a retried payment or refund moves nothing twice.
 *
 * Server-only.
 */

import { hospitalityT } from "./i18n";
import { repriceOrder } from "./pricing";
import { Prisma } from "@polaris/db";
import { prisma, inVenueCatalog } from "./catalog-owner";
import { HospitalityRefusal } from "./outcome";
import { publishHospitalityChange } from "./live";
import { readDiscount, readModifiers } from "./orders";
import { audit, LIVE, ownVenue, STANDING, touchOrder, type Actor } from "./audit";
import { venueOnShelf } from "./shelf";
import { orderTotals, type Discount } from "../model/pricing";
import type { GroupInput, ProgramInput, RedeemInput } from "../model/customer-schemas";
import {
    earningBase,
    pointsEarned,
    pointsValue,
    readProgram,
    redeemProblem,
    reversal,
    rewardLine,
    rewardValue,
    stamps,
    stampsEarned,
    unitOf,
    type LoyaltyProgram,
    type LoyaltyUnit
} from "../model/loyalty";

type Db = Prisma.TransactionClient | typeof prisma;

/** The group a venue's customers and program belong to: the venue it shares them with, or itself. */
export async function groupOf(db: Db, venueId: string): Promise<string> {
    const venue = await db.hospitalityVenue.findUnique({
        where: { id: venueId },
        select: { loyaltyGroupId: true }
    });
    if (!venue) throw new HospitalityRefusal("orders.gone");
    return venue.loyaltyGroupId ?? venueId;
}

export async function programOf(db: Db, groupId: string): Promise<LoyaltyProgram> {
    return readProgram(await db.hospitalityLoyaltyProgram.findUnique({ where: { groupId } }));
}

/** Each customer's ledger balance in `unit`, before what open checks hold. */
export async function ledgerBalances(
    db: Db,
    customerIds: readonly string[],
    unit: LoyaltyUnit
): Promise<Map<string, number>> {
    if (customerIds.length === 0) return new Map();
    const rows = await db.hospitalityLoyaltyEntry.groupBy({
        by: ["customerId"],
        where: { customerId: { in: [...customerIds] }, unit },
        _sum: { amount: true }
    });
    return new Map(rows.map((r) => [r.customerId, r._sum.amount ?? 0]));
}

/** What the customer's open checks hold for their rewards, leaving out `except`. */
export async function heldBy(
    db: Db,
    customerId: string,
    unit: LoyaltyUnit,
    except: string | null = null
): Promise<number> {
    const held = await db.hospitalityOrder.aggregate({
        where: {
            customerId,
            rewardKind: unit,
            status: { in: LIVE },
            ...(except ? { id: { not: except } } : {})
        },
        _sum: { rewardUnits: true }
    });
    return held._sum.rewardUnits ?? 0;
}

/** What the customer may spend now: the ledger less what their open checks hold. */
export async function availableTo(
    db: Db,
    customerId: string,
    unit: LoyaltyUnit,
    except: string | null = null
): Promise<number> {
    const [ledger, held] = await Promise.all([
        ledgerBalances(db, [customerId], unit),
        heldBy(db, customerId, unit, except)
    ]);
    return (ledger.get(customerId) ?? 0) - held;
}

export interface LoyaltySettings {
    readonly program: LoyaltyProgram;
    /** The venue whose customers this one shares; null: its own. */
    readonly groupVenueId: string | null;
    /** Other venues that share this one's (so it cannot join another group). */
    readonly members: number;
    /** Venues it may share with: those with customers of their own. */
    readonly venues: ReadonlyArray<{ id: string; name: string }>;
    readonly categories: ReadonlyArray<{ id: string; name: string }>;
}

export async function readLoyaltySettings(
    venueId: string,
    shelf: Prisma.HospitalityVenueWhereInput = {}
): Promise<LoyaltySettings> {
    const venue = await prisma.hospitalityVenue.findFirst({
        where: { id: venueId, ...shelf },
        select: { loyaltyGroupId: true }
    });
    if (!venue) throw new HospitalityRefusal("orders.gone");
    const groupId = venue.loyaltyGroupId ?? venueId;
    const [program, members, venues, categories] = await Promise.all([
        programOf(prisma, groupId),
        prisma.hospitalityVenue.count({ where: { loyaltyGroupId: venueId } }),
        prisma.hospitalityVenue.findMany({
            where: { loyaltyGroupId: null, id: { not: venueId }, ...shelf },
            select: { id: true, name: true },
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            take: 200
        }),
        inVenueCatalog(venueId, () => prisma.hospitalityCategory.findMany({
            select: { id: true, name: true },
            orderBy: { position: "asc" },
            take: 200
        }))
    ]);
    return { program, groupVenueId: venue.loyaltyGroupId, members, venues, categories };
}

/** Sets the program of the venue's group. Turning it off keeps every balance for when it is on again. */
export async function saveProgram(input: ProgramInput, actor: Actor): Promise<LoyaltyProgram> {
    ownVenue(actor, input.venueId);
    await venueOnShelf(actor, input.venueId);
    const { venueId, ...data } = input;
    const groupId = await groupOf(prisma, venueId);
    await prisma.$transaction(async (tx) => {
        await tx.hospitalityLoyaltyProgram.upsert({
            where: { groupId },
            create: { groupId, ...data },
            update: data
        });
        await audit(tx, actor, { venueId, kind: "loyalty.program", payload: { groupId, ...data } });
    });
    publishHospitalityChange({ venueId, actorId: actor.id, topic: "cash" });
    return readProgram(data);
}

/**
 * Shares another venue's customers and program, or goes back to this venue's
 * own. Only a venue with its own can be shared with, and a venue others share
 * cannot join another: a group is one venue and those that point at it.
 * Customers stay where they were made; going back finds them again.
 */
export async function setLoyaltyGroup(input: GroupInput, actor: Actor): Promise<void> {
    ownVenue(actor, input.venueId);
    await venueOnShelf(actor, input.venueId);
    const target = input.groupVenueId === input.venueId ? null : input.groupVenueId;
    // Customers are shared only within one workspace.
    if (target) await venueOnShelf(actor, target);
    await prisma.$transaction(async (tx) => {
        const venue = await tx.hospitalityVenue.findUnique({
            where: { id: input.venueId },
            select: { id: true }
        });
        if (!venue) throw new HospitalityRefusal("orders.gone");
        if (target) {
            const root = await tx.hospitalityVenue.findUnique({
                where: { id: target },
                select: { loyaltyGroupId: true }
            });
            if (!root || root.loyaltyGroupId !== null)
                throw new HospitalityRefusal("loyalty.groupNotOwn");
            if ((await tx.hospitalityVenue.count({ where: { loyaltyGroupId: input.venueId } })) > 0)
                throw new HospitalityRefusal("loyalty.groupInUse");
        }
        await tx.hospitalityVenue.update({
            where: { id: input.venueId },
            data: { loyaltyGroupId: target }
        });
        await audit(tx, actor, {
            venueId: input.venueId,
            kind: "loyalty.group",
            payload: { groupVenueId: target }
        });
    });
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "cash" });
}

const REWARD_ORDER = {
    id: true,
    venueId: true,
    status: true,
    customerId: true,
    discount: true,
    taxIncluded: true,
    serviceBp: true,
    rewardKind: true,
    rewardLineId: true,
    rewardUnits: true,
    payments: { where: STANDING, select: { id: true }, take: 1 },
    lines: {
        select: {
            id: true,
            productId: true,
            unitPrice: true,
            quantity: true,
            taxRateBp: true,
            modifiers: true,
            discount: true,
            status: true,
            promoOff: true,
            surcharge: true
        }
    }
} as const;

/** The check a reward goes on: this venue's, still open, with a customer and nothing paid yet. */
async function rewardCheck(orderId: string, actor: Actor) {
    const order = await prisma.hospitalityOrder.findUnique({
        where: { id: orderId },
        select: REWARD_ORDER
    });
    if (!order) throw new HospitalityRefusal("orders.gone");
    ownVenue(actor, order.venueId);
    await venueOnShelf(actor, order.venueId);
    if (!LIVE.includes(order.status)) throw new HospitalityRefusal("orders.closed");
    if (!order.customerId) throw new HospitalityRefusal("loyalty.noCustomer");
    if (order.payments.length > 0) throw new HospitalityRefusal("loyalty.afterPayment");
    return { ...order, customerId: order.customerId };
}

/** Stored lines as the pricing model reads them. */
function pricedLines<T extends { modifiers: unknown; discount: unknown }>(lines: readonly T[]) {
    return lines.map((l) => ({
        ...l,
        modifiers: readModifiers(l.modifiers),
        discount: readDiscount(l.discount)
    }));
}

/**
 * Puts a reward on a check: points as the order's discount, or a stamp card
 * as one item's discount. The customer's row is locked first, so two tills
 * spending one balance run one after the other and the second sees the first.
 */
export async function redeem(
    input: RedeemInput,
    actor: Actor
): Promise<{ value: number; units: number }> {
    const head = await rewardCheck(input.orderId, actor);
    if (head.rewardKind !== "") throw new HospitalityRefusal("loyalty.rewardOnCheck");
    const groupId = await groupOf(prisma, head.venueId);
    const program = await programOf(prisma, groupId);
    if (program.kind !== input.kind) throw new HospitalityRefusal("loyalty.off");
    const t = await hospitalityT();
    const done = await prisma.$transaction(async (tx) => {
        const locked = await tx.hospitalityCustomer.updateMany({
            where: { id: head.customerId, groupId, erasedAt: null },
            data: { updatedAt: new Date() }
        });
        if (locked.count === 0) throw new HospitalityRefusal("customers.gone");
        await touchOrder(tx, head.id, actor, input.version);
        const order = await tx.hospitalityOrder.findUniqueOrThrow({
            where: { id: head.id },
            select: REWARD_ORDER
        });
        if (order.payments.length > 0) throw new HospitalityRefusal("loyalty.afterPayment");
        if (order.rewardKind !== "" || order.customerId !== head.customerId)
            throw new HospitalityRefusal("orders.changed");
        const available = await availableTo(tx, head.customerId, input.kind, order.id);
        const lines = pricedLines(order.lines);
        if (input.kind === "points") {
            // Points are the order's discount: a check that already carries one keeps it, untouched.
            if (readDiscount(order.discount)) throw new HospitalityRefusal("loyalty.discountTaken");
            const due = orderTotals(lines, null, order.taxIncluded, order.serviceBp).subtotal;
            const problem = redeemProblem(input.points, available, due, program);
            if (problem) throw new HospitalityRefusal(problem);
            const value = pointsValue(input.points, program);
            const discount: Discount = {
                kind: "amount",
                value,
                reason: t("loyalty.reasonPoints", { points: input.points })
            };
            await tx.hospitalityOrder.update({
                where: { id: order.id },
                data: {
                    discount: { ...discount } as Prisma.InputJsonValue,
                    rewardKind: "points",
                    rewardUnits: input.points,
                    rewardLineId: null
                }
            });
            await audit(tx, actor, {
                venueId: order.venueId,
                orderId: order.id,
                subjectId: head.customerId,
                kind: "loyalty.redeem",
                payload: { unit: "points", units: input.points, value }
            });
            return { value, units: input.points };
        }
        if (available < program.stampsForReward) throw new HospitalityRefusal("loyalty.notEnough");
        const products = await inVenueCatalog(head.venueId, () => tx.hospitalityProduct.findMany({
            where: { id: { in: lines.flatMap((l) => (l.productId ? [l.productId] : [])) } },
            select: { id: true, categoryId: true }
        }));
        const category = new Map(products.map((p) => [p.id, p.categoryId]));
        const stamped = lines.map((l) => ({
            ...l,
            categoryId: l.productId ? (category.get(l.productId) ?? null) : null
        }));
        const line = input.lineId
            ? stamped.find((l) => l.id === input.lineId)
            : rewardLine(stamped, program);
        if (!line || line.status === "void" || line.discount || !stamps(line.categoryId, program))
            throw new HospitalityRefusal("loyalty.noRewardLine");
        // A line with a discount of its own takes no offer, so the free item is the whole unit.
        const value = rewardValue({ ...line, promoOff: 0 });
        if (value <= 0) throw new HospitalityRefusal("loyalty.noRewardLine");
        const discount: Discount = { kind: "amount", value, reason: t("loyalty.reasonStamps") };
        await tx.hospitalityOrderLine.update({
            where: { id: line.id },
            data: { discount: { ...discount } as Prisma.InputJsonValue }
        });
        await tx.hospitalityOrder.update({
            where: { id: order.id },
            data: {
                rewardKind: "stamps",
                rewardUnits: program.stampsForReward,
                rewardLineId: line.id
            }
        });
        await repriceOrder(tx, order.id);
        await audit(tx, actor, {
            venueId: order.venueId,
            orderId: order.id,
            subjectId: head.customerId,
            kind: "loyalty.redeem",
            payload: { unit: "stamps", units: program.stampsForReward, value, lineId: line.id }
        });
        return { value, units: program.stampsForReward };
    });
    publishHospitalityChange({ venueId: head.venueId, actorId: actor.id, topic: "orders" });
    return done;
}

/** Takes a reward off a check before it is paid: its discount goes and the balance holds nothing for it. */
export async function cancelReward(orderId: string, actor: Actor, version?: number): Promise<void> {
    const head = await rewardCheck(orderId, actor);
    if (head.rewardKind === "") return;
    await prisma.$transaction(async (tx) => {
        await touchOrder(tx, head.id, actor, version);
        const order = await tx.hospitalityOrder.findUniqueOrThrow({
            where: { id: head.id },
            select: REWARD_ORDER
        });
        if (order.payments.length > 0) throw new HospitalityRefusal("loyalty.afterPayment");
        if (order.rewardKind === "points")
            await tx.hospitalityOrder.update({
                where: { id: order.id },
                data: { discount: Prisma.DbNull }
            });
        if (order.rewardKind === "stamps" && order.rewardLineId) {
            await tx.hospitalityOrderLine.updateMany({
                where: { id: order.rewardLineId, orderId: order.id },
                data: { discount: Prisma.DbNull }
            });
        }
        await tx.hospitalityOrder.update({
            where: { id: order.id },
            data: { rewardKind: "", rewardUnits: 0, rewardLineId: null }
        });
        await repriceOrder(tx, order.id);
        await audit(tx, actor, {
            venueId: order.venueId,
            orderId: order.id,
            subjectId: order.customerId,
            kind: "loyalty.cancel",
            payload: { unit: order.rewardKind, units: order.rewardUnits }
        });
    });
    publishHospitalityChange({ venueId: head.venueId, actorId: actor.id, topic: "orders" });
}

/** A paid check as the ledger reads it, inside the payment's transaction. */
export interface PaidForLoyalty {
    readonly id: string;
    readonly venueId: string;
    readonly customerId: string | null;
    readonly rewardKind: string;
    readonly rewardLineId: string | null;
    readonly rewardUnits: number;
    readonly lines: ReadonlyArray<{
        id: string;
        productId: string | null;
        unitPrice: number;
        quantity: number;
        taxRateBp: number;
        status: string;
        modifiers: unknown;
        discount: unknown;
        promoOff: number;
        surcharge: number;
    }>;
}

/**
 * The ledger moves of a check paid in full (inside the payment's
 * transaction): the reward it held is spent, and what it paid earns - points
 * on what it charged less its service charge and any delivery fee, stamps on
 * its stamping items.
 * A check whose customer is no longer of this venue's group earns nothing.
 */
export async function settleLoyalty(
    tx: Prisma.TransactionClient,
    order: PaidForLoyalty,
    totals: { total: number; service: number },
    actor: Actor
): Promise<{ unit: LoyaltyUnit; earned: number } | null> {
    if (!order.customerId) return null;
    // A delivery's fee is its own line: it is charged, but never earns.
    const delivery = await tx.hospitalityDelivery.findUnique({
        where: { orderId: order.id },
        select: { feeLineId: true }
    });
    const feeLineId = delivery?.feeLineId ?? null;
    const fees = order.lines
        .filter((l) => l.id === feeLineId && l.status !== "void")
        .reduce((sum, l) => sum + l.unitPrice * l.quantity, 0);
    const lines = pricedLines(order.lines.filter((l) => l.id !== feeLineId));
    const entries: Prisma.HospitalityLoyaltyEntryCreateManyInput[] = [];
    const base = {
        customerId: order.customerId,
        venueId: order.venueId,
        orderId: order.id,
        byName: actor.name
    };
    if ((order.rewardKind === "points" || order.rewardKind === "stamps") && order.rewardUnits > 0) {
        // A free item whose line was taken off the check (or moved off it) spends nothing.
        const kept =
            order.rewardKind === "points" ||
            lines.some((l) => l.id === order.rewardLineId && l.status !== "void" && l.discount);
        if (kept)
            entries.push({
                ...base,
                key: `redeem:${order.id}`,
                unit: order.rewardKind,
                kind: "redeem",
                amount: -order.rewardUnits
            });
    }
    const [customer, groupId] = await Promise.all([
        tx.hospitalityCustomer.findUnique({
            where: { id: order.customerId },
            select: { groupId: true, erasedAt: true }
        }),
        groupOf(tx, order.venueId)
    ]);
    let earned: { unit: LoyaltyUnit; earned: number } | null = null;
    if (customer && !customer.erasedAt && customer.groupId === groupId) {
        const program = await programOf(tx, groupId);
        const unit = unitOf(program);
        if (unit === "points") {
            earned = { unit, earned: pointsEarned(earningBase(totals, fees), program) };
        } else if (unit === "stamps") {
            const products = await inVenueCatalog(order.venueId, () => tx.hospitalityProduct.findMany({
                where: { id: { in: lines.flatMap((l) => (l.productId ? [l.productId] : [])) } },
                select: { id: true, categoryId: true }
            }));
            const category = new Map(products.map((p) => [p.id, p.categoryId]));
            const stamped = lines.map((l) => ({
                ...l,
                categoryId: l.productId ? (category.get(l.productId) ?? null) : null
            }));
            earned = {
                unit,
                earned: stampsEarned(
                    stamped,
                    program,
                    order.rewardKind === "stamps" ? order.rewardLineId : null
                )
            };
        }
        if (earned && earned.earned > 0)
            entries.push({
                ...base,
                key: `earn:${order.id}`,
                unit: earned.unit,
                kind: "earn",
                amount: earned.earned
            });
    }
    if (entries.length > 0) {
        await tx.hospitalityLoyaltyEntry.createMany({ data: entries, skipDuplicates: true });
        await audit(tx, actor, {
            venueId: order.venueId,
            orderId: order.id,
            subjectId: order.customerId,
            kind: "loyalty.settle",
            payload: {
                moves: entries.map((e) => ({ kind: e.kind, unit: e.unit, amount: e.amount }))
            }
        });
    }
    return earned;
}

/**
 * A refund on a paid check takes back its share of what the check earned
 * (inside the refund's transaction). `refunded` is every amount given back on
 * the check so far, this one included, tips left out.
 */
export async function reverseOnRefund(
    tx: Prisma.TransactionClient,
    order: { id: string; venueId: string; total: number },
    refundId: string,
    refunded: number,
    actor: Actor
): Promise<number> {
    const earn = await tx.hospitalityLoyaltyEntry.findUnique({
        where: { key: `earn:${order.id}` },
        select: { customerId: true, unit: true, amount: true }
    });
    if (!earn || earn.amount <= 0) return 0;
    const back = await tx.hospitalityLoyaltyEntry.aggregate({
        where: { orderId: order.id, kind: "reverse" },
        _sum: { amount: true }
    });
    const take = reversal(earn.amount, -(back._sum.amount ?? 0), refunded, order.total);
    if (take <= 0) return 0;
    await tx.hospitalityLoyaltyEntry.createMany({
        data: [
            {
                key: `reverse:${refundId}`,
                customerId: earn.customerId,
                venueId: order.venueId,
                orderId: order.id,
                unit: earn.unit,
                kind: "reverse",
                amount: -take,
                byName: actor.name
            }
        ],
        skipDuplicates: true
    });
    await audit(tx, actor, {
        venueId: order.venueId,
        orderId: order.id,
        subjectId: earn.customerId,
        kind: "loyalty.reverse",
        payload: { unit: earn.unit, amount: -take, refundId }
    });
    return take;
}

/**
 * A reopened check gives everything back: what it earned is taken back in
 * full and the reward it spent is restored, since the new check is charged
 * (and may be rewarded) again.
 */
export async function undoOnReopen(
    tx: Prisma.TransactionClient,
    order: { id: string; venueId: string },
    actor: Actor
): Promise<void> {
    const moves = await tx.hospitalityLoyaltyEntry.findMany({
        where: { orderId: order.id },
        select: { customerId: true, unit: true, kind: true, amount: true }
    });
    const earn = moves.find((m) => m.kind === "earn");
    const spent = moves.find((m) => m.kind === "redeem");
    const data: Prisma.HospitalityLoyaltyEntryCreateManyInput[] = [];
    if (earn) {
        const left =
            earn.amount +
            moves.filter((m) => m.kind === "reverse").reduce((s, m) => s + m.amount, 0);
        if (left > 0)
            data.push({
                key: `reverse:reopen:${order.id}`,
                customerId: earn.customerId,
                venueId: order.venueId,
                orderId: order.id,
                unit: earn.unit,
                kind: "reverse",
                amount: -left,
                byName: actor.name
            });
    }
    if (spent)
        data.push({
            key: `restore:${order.id}`,
            customerId: spent.customerId,
            venueId: order.venueId,
            orderId: order.id,
            unit: spent.unit,
            kind: "restore",
            amount: -spent.amount,
            byName: actor.name
        });
    if (data.length === 0) return;
    await tx.hospitalityLoyaltyEntry.createMany({ data, skipDuplicates: true });
    await audit(tx, actor, {
        venueId: order.venueId,
        orderId: order.id,
        subjectId: (earn ?? spent)?.customerId ?? null,
        kind: "loyalty.reopen",
        payload: { moves: data.map((e) => ({ kind: e.kind, unit: e.unit, amount: e.amount })) }
    });
}

/** What the receipt of a check with a customer says about their card, or null when there is nothing to say. */
export interface ReceiptLoyalty {
    readonly unit: LoyaltyUnit;
    readonly balance: number;
    /** Stamps for a free one (stamps only). */
    readonly target: number;
    readonly cardToken: string | null;
}

export async function loyaltyOfCustomer(
    customerId: string,
    venueId: string
): Promise<ReceiptLoyalty | null> {
    const customer = await prisma.hospitalityCustomer.findUnique({
        where: { id: customerId },
        select: { groupId: true, erasedAt: true, cardToken: true }
    });
    if (!customer || customer.erasedAt) return null;
    const groupId = await groupOf(prisma, venueId).catch(() => null);
    if (groupId !== customer.groupId) return null;
    const program = await programOf(prisma, groupId);
    const unit = unitOf(program);
    if (!unit) return null;
    return {
        unit,
        balance: Math.max(0, await availableTo(prisma, customerId, unit)),
        target: program.stampsForReward,
        cardToken: customer.cardToken
    };
}

/** For the public receipt page: the paid check's customer's balance, by the receipt's own token. */
export async function receiptLoyalty(token: string): Promise<ReceiptLoyalty | null> {
    if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return null;
    const order = await prisma.hospitalityOrder.findUnique({
        where: { receiptToken: token },
        select: { status: true, customerId: true, venueId: true }
    });
    if (!order || order.status !== "paid" || !order.customerId) return null;
    return loyaltyOfCustomer(order.customerId, order.venueId);
}
