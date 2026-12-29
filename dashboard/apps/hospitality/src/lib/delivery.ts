/**
 * Delivery orders: an order with no table, the customer and the address on a
 * row of its own (HospitalityDelivery, keyed by the order's id), and a board
 * that moves it from received to delivered.
 *
 * - The delivery is opened in the transaction that opens its order, with the
 *   venue's terms copied onto it, so a later change of fee never touches an
 *   order already taken and a replayed open writes nothing twice.
 * - The fee is an order line of its own (no product, never sent to a
 *   station), priced again with every change to the check (`keepDeliveryFee`,
 *   called by `repriceOrder`), so the totals, the taxes, the tickets, the X/Z
 *   and the reports all carry it with no arithmetic of their own. It pays the
 *   venue's standard rate: the delivery is a service of its own, not food
 *   (Spain's general IVA for a service charged separately). A venue with no
 *   rates falls back to its country's standard rate, and 21 % with no country.
 *   A fee taken off the check by staff stays off.
 * - The kitchen's own work moves it: sent is in the kitchen, every line ready
 *   is ready, a recall puts it back (`kitchenMoves`). The board moves it one
 *   step forward or back; delivered takes the payment at the door through the
 *   till (`collect`), with the driver on it, so the Z knows what each driver
 *   owes the drawer.
 * - Every step names where it comes from: a replay of a step already taken is
 *   a no-op, and a step on what another screen has moved since is refused.
 *
 * Server-only.
 */

import { worksAt } from "../model/staff-venues";
import { firedLines } from "../model/void-approval";
import { randomUUID } from "node:crypto";
import { Prisma, prisma } from "@polaris/db";
import { HospitalityRefusal } from "./outcome";
import { audit, LIVE, ownVenue, STANDING, type Actor } from "./audit";
import { publishHospitalityChange } from "./live";
import { hospitalityT } from "./i18n";
import { lineTotal, orderTotals, type Discount, type PricedModifier } from "../model/pricing";
import { presetFor, readRates } from "../model/tax-presets";
import {
    addressLine,
    belowMinimum,
    boardOrder,
    canMove,
    changeToCarry,
    deliveryDone,
    deliveryFee,
    deliveryLate,
    deliveryPayment,
    deliveryStatus,
    DONE_FOR_MS,
    kitchenMove,
    knownAddresses,
    mapLink,
    phoneKey,
    stampsFor,
    toCollect,
    type DeliveryPayment,
    type DeliveryStatus,
    type DeliveryTerms
} from "../model/delivery";
import type {
    DeliveryDetails,
    DeliveryStepInput,
    DeliveryTermsInput
} from "../model/delivery-schemas";

type Tx = Prisma.TransactionClient;

const OPEN_STATUSES: DeliveryStatus[] = ["received", "kitchen", "ready", "out"];

/** A stored discount, read safely: anything unreadable is none (as lib/orders reads it). */
function storedDiscount(raw: unknown): Discount | null {
    const d = raw as { kind?: unknown; value?: unknown; reason?: unknown } | null;
    return d && (d.kind === "percent" || d.kind === "amount") && typeof d.value === "number"
        ? { kind: d.kind, value: d.value, reason: typeof d.reason === "string" ? d.reason : "" }
        : null;
}

function priced<
    T extends {
        unitPrice: number;
        quantity: number;
        taxRateBp: number;
        modifiers: unknown;
        discount: unknown;
        status: string;
        promoOff: number;
        surcharge: number;
    }
>(line: T) {
    const modifiers: PricedModifier[] = Array.isArray(line.modifiers)
        ? (line.modifiers as Array<{ name?: unknown; price?: unknown }>).flatMap((m) =>
              typeof m?.name === "string" && typeof m.price === "number"
                  ? [{ name: m.name, price: m.price }]
                  : []
          )
        : [];
    return { ...line, modifiers, discount: storedDiscount(line.discount) };
}

/** The venue's standard tax rate, the one a delivery fee pays. */
export function feeTaxRate(venue: { taxRates: unknown; country: string }): number {
    return readRates(venue.taxRates)?.standard ?? presetFor(venue.country).rates.standard ?? 2100;
}

/** The venue's delivery terms as stored (0 is off for each). */
export function termsOf(venue: {
    deliveryFee: number;
    deliveryFreeOver: number;
    deliveryMinimum: number;
}): DeliveryTerms {
    return {
        fee: venue.deliveryFee,
        freeOver: venue.deliveryFreeOver,
        minimum: venue.deliveryMinimum
    };
}

function detailsData(details: DeliveryDetails) {
    return {
        name: details.name,
        phone: details.phone,
        phoneKey: phoneKey(details.phone),
        street: details.street,
        number: details.number,
        floor: details.floor,
        postcode: details.postcode,
        city: details.city,
        notes: details.notes,
        wantedAt: details.wantedAt ? new Date(details.wantedAt) : null,
        payment: details.payment,
        changeFor: details.payment === "cash" ? details.changeFor : 0
    };
}

/** Opens the delivery of a new order, inside the transaction that made the order. */
export async function openDelivery(
    tx: Tx,
    input: { orderId: string; venueId: string; details: DeliveryDetails }
): Promise<void> {
    const venue = await tx.hospitalityVenue.findUnique({
        where: { id: input.venueId },
        select: {
            deliveryFee: true,
            deliveryFreeOver: true,
            deliveryMinimum: true,
            taxRates: true,
            country: true
        }
    });
    const terms = venue ? termsOf(venue) : { fee: 0, freeOver: 0, minimum: 0 };
    await tx.hospitalityDelivery.createMany({
        data: [
            {
                orderId: input.orderId,
                venueId: input.venueId,
                ...detailsData(input.details),
                fee: terms.fee,
                freeOver: terms.freeOver,
                minimum: terms.minimum,
                feeTaxBp: venue ? feeTaxRate(venue) : 2100
            }
        ],
        skipDuplicates: true
    });
}

/** The goods of a delivery's check: every live line but the fee's. */
function goodsTotal(
    lines: ReadonlyArray<{
        id: string;
        unitPrice: number;
        quantity: number;
        taxRateBp: number;
        modifiers: unknown;
        discount: unknown;
        status: string;
        promoOff: number;
        surcharge: number;
    }>,
    feeLineId: string | null
): { count: number; subtotal: number } {
    const goods = lines.filter((l) => l.id !== feeLineId && l.status !== "void");
    return {
        count: goods.length,
        subtotal: goods.reduce((sum, l) => sum + lineTotal(priced(l)), 0)
    };
}

const LINE_FIELDS = {
    id: true,
    unitPrice: true,
    quantity: true,
    taxRateBp: true,
    modifiers: true,
    discount: true,
    status: true,
    promoOff: true,
    surcharge: true
} as const;

/**
 * Prices the fee line of a delivery's check again: the venue's fee, nothing
 * from the free threshold on, and no line at all while the check holds
 * nothing. Called inside every write that changes a check (`repriceOrder`).
 */
export async function keepDeliveryFee(tx: Tx, orderId: string): Promise<void> {
    const delivery = await tx.hospitalityDelivery.findUnique({
        where: { orderId },
        select: {
            fee: true,
            freeOver: true,
            minimum: true,
            feeTaxBp: true,
            feeLineId: true,
            status: true
        }
    });
    if (!delivery || delivery.fee <= 0 || deliveryDone(deliveryStatus(delivery.status))) return;
    const lines = await tx.hospitalityOrderLine.findMany({
        where: { orderId },
        select: LINE_FIELDS
    });
    const goods = goodsTotal(lines, delivery.feeLineId);
    const fee = goods.count > 0 ? deliveryFee(goods.subtotal, delivery) : 0;
    const line = delivery.feeLineId ? lines.find((l) => l.id === delivery.feeLineId) : undefined;
    if (!line) {
        if (goods.count === 0) return;
        const id = randomUUID();
        // Claimed first: two writes racing make one fee line, never two.
        const claimed = await tx.hospitalityDelivery.updateMany({
            where: { orderId, feeLineId: null },
            data: { feeLineId: id }
        });
        if (claimed.count === 0) return;
        const t = await hospitalityT();
        await tx.hospitalityOrderLine.create({
            data: {
                id,
                orderId,
                productId: null,
                name: t("delivery.feeLine"),
                unitPrice: fee,
                taxRateBp: delivery.feeTaxBp,
                quantity: 1,
                station: "",
                status: "served",
                byName: ""
            }
        });
        return;
    }
    // Taken off the check by staff (waived): it stays off.
    if (line.status === "void" || line.unitPrice === fee) return;
    await tx.hospitalityOrderLine.update({ where: { id: line.id }, data: { unitPrice: fee } });
}

/** Refuses sending a delivery below the venue's minimum order to the kitchen. */
export async function checkMinimum(tx: Tx, orderId: string): Promise<void> {
    const delivery = await tx.hospitalityDelivery.findUnique({
        where: { orderId },
        select: { minimum: true, feeLineId: true, status: true }
    });
    if (!delivery || delivery.minimum <= 0 || delivery.status !== "received") return;
    const lines = await tx.hospitalityOrderLine.findMany({
        where: { orderId },
        select: LINE_FIELDS
    });
    if (belowMinimum(goodsTotal(lines, delivery.feeLineId).subtotal, delivery) > 0)
        throw new HospitalityRefusal("delivery.belowMinimum");
}

/**
 * What the kitchen just did, on the deliveries among `orderIds`: sent is in
 * the kitchen, every line ready is ready, a line recalled is back in the
 * kitchen. Runs in the kitchen's own transaction. Answers whether any moved.
 */
export async function kitchenMoves(
    tx: Tx,
    orderIds: readonly string[],
    actor: Actor,
    venueId: string
): Promise<boolean> {
    if (orderIds.length === 0) return false;
    const deliveries = await tx.hospitalityDelivery.findMany({
        where: { orderId: { in: [...orderIds] }, status: { in: ["received", "kitchen", "ready"] } },
        select: { orderId: true, status: true, feeLineId: true }
    });
    let moved = false;
    for (const d of deliveries) {
        const lines = await tx.hospitalityOrderLine.findMany({
            where: { orderId: d.orderId },
            select: { id: true, status: true }
        });
        const from = deliveryStatus(d.status);
        const to = kitchenMove(
            from,
            lines.filter((l) => l.id !== d.feeLineId).map((l) => l.status)
        );
        if (!to) continue;
        const now = new Date();
        const stamps =
            from === "received" && to === "ready"
                ? { kitchenAt: now, readyAt: now }
                : stampsFor(from, to, now);
        const done = await tx.hospitalityDelivery.updateMany({
            where: { orderId: d.orderId, status: from },
            data: { status: to, ...stamps }
        });
        if (done.count === 0) continue;
        moved = true;
        await audit(tx, actor, {
            venueId,
            orderId: d.orderId,
            kind: `delivery.${to}`,
            payload: { from, auto: true }
        });
    }
    return moved;
}

/** A reopened delivery: its address, driver and fee go with the check it is charged on again. */
export async function moveToReopened(tx: Tx, from: string, to: string, lineIds: ReadonlyMap<string, string>): Promise<void> {
    const delivery = await tx.hospitalityDelivery.findUnique({ where: { orderId: from }, select: { feeLineId: true } });
    if (!delivery) return;
    await tx.hospitalityDelivery.updateMany({
        where: { orderId: from },
        data: { orderId: to, feeLineId: delivery.feeLineId ? (lineIds.get(delivery.feeLineId) ?? null) : null }
    });
}

/** A check voided: its delivery is canceled with it, in the void's transaction. */
export async function cancelWithOrder(tx: Tx, orderId: string): Promise<void> {
    await tx.hospitalityDelivery.updateMany({
        where: { orderId, status: { in: OPEN_STATUSES } },
        data: { status: "canceled", canceledAt: new Date() }
    });
}

export interface DeliveryBrief {
    readonly name: string;
    readonly phone: string;
    readonly address: string;
    /** The address as typed, to correct it. */
    readonly parts: {
        readonly street: string;
        readonly number: string;
        readonly floor: string;
        readonly postcode: string;
        readonly city: string;
    };
    readonly notes: string;
    readonly wantedAt: string | null;
    readonly payment: DeliveryPayment;
    readonly changeFor: number;
    readonly status: DeliveryStatus;
    readonly terms: DeliveryTerms;
    /** The order line that carries the fee, so the check shows it apart. */
    readonly feeLineId: string | null;
}

type DeliveryRow = {
    orderId: string;
    name: string;
    phone: string;
    street: string;
    number: string;
    floor: string;
    postcode: string;
    city: string;
    notes: string;
    wantedAt: Date | null;
    payment: string;
    changeFor: number;
    status: string;
    fee: number;
    freeOver: number;
    minimum: number;
    feeLineId: string | null;
};

export function briefOf(row: DeliveryRow): DeliveryBrief {
    return {
        name: row.name,
        phone: row.phone,
        address: addressLine(row),
        parts: {
            street: row.street,
            number: row.number,
            floor: row.floor,
            postcode: row.postcode,
            city: row.city
        },
        notes: row.notes,
        wantedAt: row.wantedAt?.toISOString() ?? null,
        payment: deliveryPayment(row.payment),
        changeFor: row.changeFor,
        status: deliveryStatus(row.status),
        terms: { fee: row.fee, freeOver: row.freeOver, minimum: row.minimum },
        feeLineId: row.feeLineId
    };
}

/** The deliveries of some orders, by order id (the service screen's checks). */
export async function briefsOf(orderIds: readonly string[]): Promise<Map<string, DeliveryBrief>> {
    if (orderIds.length === 0) return new Map();
    const rows = await prisma.hospitalityDelivery.findMany({
        where: { orderId: { in: [...orderIds] } },
        take: 500
    });
    return new Map(rows.map((r) => [r.orderId, briefOf(r)]));
}

export interface DeliveryCard {
    readonly orderId: string;
    readonly name: string;
    readonly phone: string;
    readonly address: string;
    readonly mapUrl: string | null;
    readonly notes: string;
    readonly wantedAt: string | null;
    readonly receivedAt: string;
    readonly status: DeliveryStatus;
    readonly payment: DeliveryPayment;
    readonly changeFor: number;
    readonly driverId: string | null;
    readonly driverName: string;
    readonly times: {
        kitchenAt: string | null;
        readyAt: string | null;
        outAt: string | null;
        deliveredAt: string | null;
        canceledAt: string | null;
    };
    readonly items: number;
    readonly total: number;
    /** What is still owed on the check. */
    readonly due: number;
    /** What the driver collects at the door, and the change to carry for it. */
    readonly collect: number;
    readonly change: number;
    readonly paid: boolean;
    readonly ticketNo: string | null;
    readonly late: boolean;
    /** The kitchen already has something of it: canceling needs a reason, and the venue's void PIN when that is on. Absent on a cached copy. */
    readonly fired?: boolean;
}

export interface DeliveryBoard {
    readonly cards: DeliveryCard[];
    /** The venue's active staff, who can be sent out with an order. */
    readonly drivers: Array<{ id: string; name: string }>;
    /** Whether voiding what the kitchen has asks a manager's PIN here (the venue's setting); absent on a cached copy (asks). */
    readonly voidApproval?: boolean;
    /** The venue's own void reasons, one tap each; empty takes the standard ones. */
    readonly voidReasons?: string[];
}

const iso = (d: Date | null) => d?.toISOString() ?? null;

/** The venue's deliveries still under way, and those finished in the last two hours. */
export async function readDeliveryBoard(venueId: string, now = Date.now()): Promise<DeliveryBoard> {
    const since = new Date(now - DONE_FOR_MS);
    const [rows, drivers, venue] = await Promise.all([
        prisma.hospitalityDelivery.findMany({
            where: {
                venueId,
                receivedAt: { gte: new Date(now - 24 * 3_600_000) },
                OR: [
                    { status: { in: OPEN_STATUSES } },
                    { deliveredAt: { gte: since } },
                    { canceledAt: { gte: since } }
                ]
            },
            orderBy: { receivedAt: "asc" },
            take: 200
        }),
        prisma.hospitalityStaff.findMany({
            where: { ...worksAt(venueId), active: true },
            orderBy: { name: "asc" },
            select: { id: true, name: true },
            take: 200
        }),
        prisma.hospitalityVenue.findUnique({
            where: { id: venueId },
            select: { voidApproval: true, voidReasons: true }
        })
    ]);
    const orders = rows.length
        ? await prisma.hospitalityOrder.findMany({
              where: { id: { in: rows.map((r) => r.orderId) }, venueId },
              select: {
                  id: true,
                  status: true,
                  discount: true,
                  taxIncluded: true,
                  serviceBp: true,
                  ticketNo: true,
                  lines: { select: { ...LINE_FIELDS, sentAt: true } },
                  payments: { where: STANDING, select: { amount: true, rounding: true } }
              }
          })
        : [];
    const byId = new Map(orders.map((o) => [o.id, o]));
    const cards: DeliveryCard[] = rows.map((row) => {
        const order = byId.get(row.orderId);
        const lines = (order?.lines ?? []).map(priced);
        const total = order
            ? orderTotals(lines, storedDiscount(order.discount), order.taxIncluded, order.serviceBp)
                  .total
            : 0;
        const paidSoFar = (order?.payments ?? []).reduce((s, p) => s + p.amount + p.rounding, 0);
        const paid = order?.status === "paid";
        const due = paid ? 0 : Math.max(0, total - paidSoFar);
        const payment = deliveryPayment(row.payment);
        const status = deliveryStatus(row.status);
        const collect = toCollect(payment, due);
        const wantedAt = iso(row.wantedAt);
        return {
            orderId: row.orderId,
            name: row.name,
            phone: row.phone,
            address: addressLine(row),
            mapUrl: mapLink(row),
            notes: row.notes,
            wantedAt,
            receivedAt: row.receivedAt.toISOString(),
            status,
            payment,
            changeFor: row.changeFor,
            driverId: row.driverId,
            driverName: row.driverName,
            times: {
                kitchenAt: iso(row.kitchenAt),
                readyAt: iso(row.readyAt),
                outAt: iso(row.outAt),
                deliveredAt: iso(row.deliveredAt),
                canceledAt: iso(row.canceledAt)
            },
            items: lines
                .filter((l) => l.id !== row.feeLineId && l.status !== "void")
                .reduce((s, l) => s + l.quantity, 0),
            total,
            due,
            collect,
            change: payment === "cash" ? changeToCarry(collect, row.changeFor) : 0,
            paid,
            ticketNo: order?.ticketNo ?? null,
            late: deliveryLate(status, wantedAt, now),
            fired: firedLines((order?.lines ?? []).filter((l) => l.id !== row.feeLineId)).length > 0
        };
    });
    return {
        cards: cards.sort(boardOrder),
        drivers,
        voidApproval: venue?.voidApproval ?? true,
        voidReasons: venue?.voidReasons ?? []
    };
}

async function deliveryOf(orderId: string, actor: Actor) {
    const row = await prisma.hospitalityDelivery.findUnique({ where: { orderId } });
    if (!row) throw new HospitalityRefusal("delivery.gone");
    ownVenue(actor, row.venueId);
    return row;
}

/** The payment taken at the door, through the till (lib/till `pay`): the action hands it in, so this stays testable. */
export type Collect = (payment: {
    orderId: string;
    paymentId: string;
    method: "cash" | "card";
    due: number;
    changeFor: number;
    driverId: string | null;
}) => Promise<void>;

async function dueOf(orderId: string): Promise<{ status: string; due: number }> {
    const order = await prisma.hospitalityOrder.findUnique({
        where: { id: orderId },
        select: {
            status: true,
            discount: true,
            taxIncluded: true,
            serviceBp: true,
            lines: { select: LINE_FIELDS },
            payments: { where: STANDING, select: { amount: true, rounding: true } }
        }
    });
    if (!order) throw new HospitalityRefusal("orders.gone");
    const lines = order.lines.map(priced);
    const total = orderTotals(
        lines,
        storedDiscount(order.discount),
        order.taxIncluded,
        order.serviceBp
    ).total;
    return {
        status: order.status,
        due: Math.max(0, total - order.payments.reduce((s, p) => s + p.amount + p.rounding, 0))
    };
}

/**
 * One step on the board. A step already taken (a replay, a second screen) is
 * a no-op; one on a delivery another screen has moved since is refused. Out
 * needs a driver; delivered takes what is owed at the door (`collect`) unless
 * the check is already paid, and refuses one that was to be paid before it left.
 */
export async function moveDelivery(
    input: DeliveryStepInput,
    actor: Actor,
    collect: Collect
): Promise<void> {
    const row = await deliveryOf(input.orderId, actor);
    const now = deliveryStatus(row.status);
    if (now === input.to) return;
    if (now !== input.from) throw new HospitalityRefusal("delivery.changed");
    if (!canMove(input.from, input.to)) throw new HospitalityRefusal("delivery.badStep");
    if (input.to === "out" && !row.driverId) throw new HospitalityRefusal("delivery.noDriver");
    let collected: { method: string; amount: number } | null = null;
    if (input.to === "delivered") {
        const { status, due } = await dueOf(input.orderId);
        if (status === "void") throw new HospitalityRefusal("orders.closed");
        if (status !== "paid" && due > 0) {
            const payment = deliveryPayment(row.payment);
            if (payment === "paid") throw new HospitalityRefusal("delivery.unpaid");
            if (!input.paymentId) throw new HospitalityRefusal("delivery.unpaid");
            await collect({
                orderId: input.orderId,
                paymentId: input.paymentId,
                method: payment,
                due,
                changeFor: row.changeFor,
                driverId: row.driverId
            });
            collected = { method: payment, amount: due };
        }
    }
    const at = new Date();
    const changed = await prisma.$transaction(async (tx) => {
        const done = await tx.hospitalityDelivery.updateMany({
            where: { orderId: input.orderId, status: input.from },
            data: { status: input.to, ...stampsFor(input.from, input.to, at) }
        });
        if (done.count === 0) return false;
        await audit(tx, actor, {
            venueId: row.venueId,
            orderId: input.orderId,
            kind: `delivery.${input.to}`,
            payload: { from: input.from, driver: row.driverName, collected }
        });
        return true;
    });
    if (changed)
        publishHospitalityChange({ venueId: row.venueId, actorId: actor.id, topic: "orders" });
}

/** Who takes it out: one of the venue's active staff, or nobody. Not once it has left. */
export async function assignDriver(
    orderId: string,
    driverId: string | null,
    actor: Actor
): Promise<void> {
    const row = await deliveryOf(orderId, actor);
    const status = deliveryStatus(row.status);
    if (deliveryDone(status) || status === "out")
        throw new HospitalityRefusal("delivery.driverLocked");
    if (row.driverId === driverId) return;
    const driver = driverId
        ? await prisma.hospitalityStaff.findFirst({
              where: { id: driverId, ...worksAt(row.venueId), active: true },
              select: { id: true, name: true }
          })
        : null;
    if (driverId && !driver) throw new HospitalityRefusal("delivery.noSuchDriver");
    await prisma.$transaction(async (tx) => {
        await tx.hospitalityDelivery.update({
            where: { orderId },
            data: { driverId: driver?.id ?? null, driverName: driver?.name ?? "" }
        });
        await audit(tx, actor, {
            venueId: row.venueId,
            orderId,
            kind: "delivery.driver",
            payload: { driverId: driver?.id ?? null, name: driver?.name ?? "" }
        });
    });
    publishHospitalityChange({ venueId: row.venueId, actorId: actor.id, topic: "orders" });
}

/** The customer's details corrected (a wrong door, a later time). The check's label follows the name. */
export async function editDelivery(
    orderId: string,
    details: DeliveryDetails,
    actor: Actor
): Promise<void> {
    const row = await deliveryOf(orderId, actor);
    if (deliveryDone(deliveryStatus(row.status))) throw new HospitalityRefusal("delivery.finished");
    await prisma.$transaction(async (tx) => {
        await tx.hospitalityDelivery.update({ where: { orderId }, data: detailsData(details) });
        await tx.hospitalityOrder.updateMany({
            where: { id: orderId, status: { in: LIVE } },
            data: { label: details.name }
        });
        await audit(tx, actor, {
            venueId: row.venueId,
            orderId,
            kind: "delivery.edit",
            payload: {
                name: details.name,
                address: addressLine(details),
                wantedAt: details.wantedAt,
                payment: details.payment
            }
        });
    });
    publishHospitalityChange({ venueId: row.venueId, actorId: actor.id, topic: "orders" });
}

/** A paid delivery is refunded from the paid checks, never canceled here: the money has to go back first. */
export async function cancellable(orderId: string, actor: Actor): Promise<void> {
    const row = await deliveryOf(orderId, actor);
    if (deliveryStatus(row.status) === "delivered")
        throw new HospitalityRefusal("delivery.finished");
    const order = await prisma.hospitalityOrder.findUnique({
        where: { id: orderId },
        select: { status: true, _count: { select: { payments: { where: STANDING } } } }
    });
    if (order && (order.status === "paid" || order._count.payments > 0))
        throw new HospitalityRefusal("delivery.paidCancel");
}

export interface KnownCustomer {
    readonly name: string;
    readonly phone: string;
    readonly street: string;
    readonly number: string;
    readonly floor: string;
    readonly postcode: string;
    readonly city: string;
    readonly notes: string;
    readonly at: string;
}

/** Earlier deliveries of the venue to a phone, each address once, newest first: a repeat customer's address in one tap. */
export async function findCustomers(venueId: string, phone: string): Promise<KnownCustomer[]> {
    const key = phoneKey(phone);
    if (key.length < 3) return [];
    const rows = await prisma.hospitalityDelivery.findMany({
        where: { venueId, phoneKey: { contains: key } },
        orderBy: { receivedAt: "desc" },
        select: {
            name: true,
            phone: true,
            street: true,
            number: true,
            floor: true,
            postcode: true,
            city: true,
            notes: true,
            receivedAt: true
        },
        take: 30
    });
    return knownAddresses(
        rows.map(({ receivedAt, ...r }) => ({ ...r, at: receivedAt.toISOString() }))
    );
}

export async function readTerms(venueId: string): Promise<DeliveryTerms> {
    const venue = await prisma.hospitalityVenue.findUnique({
        where: { id: venueId },
        select: { deliveryFee: true, deliveryFreeOver: true, deliveryMinimum: true }
    });
    if (!venue) throw new HospitalityRefusal("orders.gone");
    return termsOf(venue);
}

/** The venue's terms for deliveries taken from now on; those already taken keep theirs. */
export async function saveTerms(input: DeliveryTermsInput, actor: Actor): Promise<void> {
    const { venueId, fee, freeOver, minimum } = input;
    await prisma.$transaction(async (tx) => {
        await tx.hospitalityVenue.update({
            where: { id: venueId },
            data: { deliveryFee: fee, deliveryFreeOver: freeOver, deliveryMinimum: minimum },
            select: { id: true }
        });
        await audit(tx, actor, {
            venueId,
            kind: "venue.delivery",
            payload: { fee, freeOver, minimum }
        });
    });
    publishHospitalityChange({ venueId, actorId: actor.id, topic: "menu" });
}
