/**
 * The floor and its orders. Every function is called by an action that has
 * already checked the permission and validated its input.
 *
 * Ids of orders and lines are made by the device that took them, so a device
 * that sends the same thing twice (a retry, a queue replayed after the network
 * came back) changes nothing the second time. Prices are always read here,
 * from the menu as the venue sells it, never taken from the device; totals are
 * always computed here with the same arithmetic the screen shows.
 *
 * Server-only.
 */

import { randomUUID } from "node:crypto";
import { carryOver, subtotalOf } from "./carry-over";
import { customRateBp } from "../model/custom-item";
import { worksAt } from "../model/staff-venues";
import { z } from "zod";
import { firesNow } from "../model/courses";
import { allergenList, type Allergen } from "../model/allergens";
import {
    chooseModifiers,
    setRefsOf,
    withShared,
    type ChoiceContext,
    type ChosenModifier
} from "../model/modifiers";
import { checkRound, readBuffet, tierGroup, wasteTotal } from "../model/buffet";
import { priceAt, readDayPrices } from "../model/menu-days";
import { childId } from "./child-id";

export { childId };
import { chooseSet, readSetMenu, SET_STATUS, type SetDish } from "../model/set-menus";
import { firedLines } from "../model/void-approval";
import { modifierGroupSchema } from "../model/schemas";
import { effectiveRate, readRates } from "../model/tax-presets";
import { Prisma } from "@polaris/db";
import { prisma, inVenueCatalog, inOrderCatalog } from "./catalog-owner";
import { HospitalityRefusal } from "./outcome";
import { enqueuePrint, ticketLanguage } from "./print-outbox";
import type { HospitalityKey } from "../../messages";
import { audit, LIVE, nextNumber, ownVenue, STANDING, touchOrder, type Actor } from "./audit";
import { pickupKey, pickupLabel } from "../model/pickup";
import {
    heldTables,
    HOLD_AFTER_MS,
    HOLD_BEFORE_MS,
    withRoomBookings,
    type TableBooking
} from "../model/reservations";
import { businessMonthDay, floorRooms } from "../model/venue-scenarios";
import { publishHospitalityChange } from "./live";
import { takeStock } from "./stock";
import { assertPaidCovered } from "./paid-guard";
import { sharedGroups } from "./modifier-sets";
import type { Approve } from "./approval";
import type { PrintLine } from "../model/order-tickets";
import * as events from "./events";
import {
    applyReprice,
    areaOfOrder,
    areaOfTable,
    hoursOf,
    itemsInArea,
    previewReprice,
    pricesOf,
    repriceOrder,
    type MovePreview
} from "./pricing";
import {
    channelOf,
    clockAt,
    readSchedule,
    onSaleNow,
    venueZone,
    type Channel,
    type Schedule
} from "../model/availability";
import {
    briefsOf,
    cancelWithOrder,
    checkMinimum,
    kitchenMoves,
    openDelivery,
    termsOf,
    type DeliveryBrief
} from "./delivery";
import { fireByPrepFor, prepModesFor, routerFor } from "./stations";
import { readPrepMinutes, releaseTimes } from "../model/fire-by-prep";
import { callWhenReady } from "./pickup";
import { DIRECT } from "../model/stations";
import { readNoteTarget, type NoteTarget } from "../model/check-note";
import type { DeliveryTerms } from "../model/delivery";
import { surchargeOf } from "../model/promotions";
import { allocate, unitWithModifiers } from "../model/pricing";
import type {
    AddLinesInput,
    AllergiesInput,
    OrderNoteInput,
    BuffetRoundInput,
    BuffetWasteInput,
    FloorInput,
    HandoverInput,
    LineSeatInput,
    OpenOrderInput,
    RemakeInput,
    SplitInput,
    VoidInput
} from "../model/order-schemas";
import {
    orderTotals,
    type Discount,
    type OrderTotals,
    type PricedModifier
} from "../model/pricing";

export interface TableView {
    readonly id: string;
    readonly roomId: string;
    readonly name: string;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly shape: string;
    readonly seats: number;
    /** When it was left to clean (its check paid); null when it is ready for guests. */
    readonly dirtySince: string | null;
    /** The last check paid at this table in the open shift: guests who order more see it. */
    readonly lastPaid?: {
        orderId: string;
        ticketNo: string | null;
        total: number;
        closedAt: string;
    } | null;
    /** The booking this table is held for now (from an hour and a half before its time to half an hour after). */
    readonly booking?: TableBooking | null;
}

export interface RoomView {
    readonly id: string;
    readonly name: string;
    /** The area (outlet) the room belongs to, null for the venue's own prices. */
    readonly areaId?: string | null;
    readonly tables: TableView[];
}

export interface LineView {
    readonly id: string;
    readonly productId: string | null;
    readonly name: string;
    readonly unitPrice: number;
    readonly taxRateBp: number;
    readonly quantity: number;
    readonly modifiers: PricedModifier[];
    readonly note: string;
    readonly course: number;
    /** "Send later": pending until its course is fired by hand. Absent on a cached copy from before it. */
    readonly held?: boolean;
    /** The guest it is for (1, 2...), 0 when shared. */
    readonly seat: number;
    /** The sent line this one makes again at no charge, or null. */
    readonly remakeOf: string | null;
    readonly station: string;
    readonly status: string;
    readonly discount: Discount | null;
    readonly sentAt: string | null;
    readonly byName: string;
    /** What a promotion takes off the line, and its name (empty for none). */
    readonly promoOff?: number;
    readonly promoName?: string;
    /** The area surcharge on the whole line. */
    readonly surcharge?: number;
    /** A dish chosen in a set menu: the set menu's line, and its name. Absent on a cached copy from before set menus. */
    readonly setOf?: string | null;
    readonly setName?: string;
    /** The buffet round it was ordered in; 0 or absent for any other line. */
    readonly round?: number;
    /** When it was taken: a buffet's time runs from its first line. Absent on a cached copy. */
    readonly createdAt?: string;
}

export interface OrderView {
    readonly id: string;
    readonly tableId: string | null;
    readonly label: string;
    readonly status: string;
    readonly covers: number;
    readonly waiterName: string;
    /** Who serves it: their account, or the staff profile it was handed to. */
    readonly waiterId: string | null;
    readonly staffId: string | null;
    readonly note: string;
    /** Which stations the check's note goes to; absent on a cached copy (read as everyone). */
    readonly noteTarget?: NoteTarget;
    readonly openedAt: string;
    readonly discount: Discount | null;
    readonly lines: LineView[];
    readonly totals: OrderTotals;
    readonly paid: number;
    /** Lines already paid for by item, so a split shows only what is left. */
    readonly paidLineIds: string[];
    /** The payments taken on it so far (a voided one is left out); absent on a cached copy. */
    readonly payments?: ReadonlyArray<{
        id: string;
        method: string;
        amount: number;
        tip: number;
        lineIds?: string[];
        byName: string;
        at: string;
    }>;
    /** Reopened from a paid check: the tip that check was paid with (0 for none); absent on a cached copy. */
    readonly formerTip?: number;
    /** Sent back with a change, so a change made on a stale view is refused. */
    readonly version: number;
    readonly updatedByName: string;
    /** A takeaway's number and when it was called, null for a table's check. */
    readonly pickupNo: number | null;
    readonly readyAt: string | null;
    /** What the guests said they cannot eat (allergen keys). */
    readonly allergies?: Allergen[];
    /** The area's minimum spend for this table (cents, 0 for none): shown, never enforced. */
    readonly minimumSpend?: number;
    readonly serviceBp?: number;
    readonly promoCode?: string;
    readonly promoIds?: string[];
    /** The voucher on the check (lib/gift-cards); absent on a cached copy from before vouchers. */
    readonly voucherId?: string | null;
    /** Where it is eaten; absent on a cached copy from before delivery, read as the table says. */
    readonly channel?: Channel;
    /** The area it sells at when it has no table: a delivery-only brand. */
    readonly areaId?: string | null;
    /** A delivery's customer, address and terms; null for any other check. */
    readonly delivery?: DeliveryBrief | null;
    /** The customer the check is for, and their name; null for none. */
    readonly customer?: { readonly id: string; readonly name: string } | null;
    /** A loyalty reward on it: points (the order's discount) or stamps (rewardLineId's); "" for none. */
    readonly rewardKind?: string;
    readonly rewardLineId?: string | null;
}

/** A takeaway paid at the counter and not handed over yet: it stays on the service strip. */
export interface PaidPickup {
    readonly id: string;
    readonly pickupNo: number;
    readonly readyAt: string | null;
    readonly ticketNo: string | null;
    readonly total: number;
}

export interface ServiceView {
    /** The venue's time zone, the clock its floor reads bookings on. Absent on a cached copy from before. */
    readonly zone?: string;
    readonly rooms: RoomView[];
    readonly orders: OrderView[];
    /** Paid takeaways still waiting to be collected (the last twelve hours), oldest number first. */
    readonly pickups?: PaidPickup[];
    /** The venue's areas with their own prices and surcharge, so a round not sent yet shows what the server will charge. */
    readonly areas?: ServiceArea[];
    /** Offers staff can put on a check by hand. */
    readonly manualOffers?: Array<{ id: string; name: string; roles: string[] }>;
    /** Whether any offer of the venue is unlocked by a code typed on the check. */
    readonly offerCodes?: boolean;
    /** Whether the till is open, so Pay can offer to open it instead of failing. Absent on a cached copy from before. */
    readonly tillOpen?: boolean;
    /** The venue's delivery fee, free threshold and minimum (0 is off), for a new delivery's check. */
    readonly deliveryTerms?: DeliveryTerms;
}

export interface ServiceArea {
    readonly id: string;
    readonly surchargeKind: string;
    readonly surchargeValue: number;
    readonly minimumSpend: number;
    /** Product id -> the area's own price. */
    readonly prices: Record<string, number>;
    /** Product id -> the hours it is sold in this area, on top of its own. Absent on a cached copy from before. */
    readonly hours?: Record<string, Schedule>;
    readonly name?: string;
    /** A delivery-only brand: offered on a takeaway or a delivery. */
    readonly brand?: boolean;
}

const discountSchema = z.object({
    kind: z.enum(["percent", "amount"]),
    value: z.number(),
    reason: z.string()
});
const modifiersSchema = z.array(
    z.object({
        id: z.string().optional(),
        name: z.string(),
        price: z.number().int(),
        count: z.number().int().optional(),
        paid: z.number().int().min(0).optional(),
        remove: z.boolean().optional(),
        station: z.string().optional(),
        text: z.string().optional()
    })
);

/** Stored JSON read total: anything unreadable is no discount, no modifiers. */
export function readDiscount(raw: unknown): Discount | null {
    const parsed = discountSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
}

export function readModifiers(raw: unknown): PricedModifier[] {
    const parsed = modifiersSchema.safeParse(raw ?? []);
    return parsed.success ? parsed.data : [];
}

/** A stored line as every reader of an order sees it (the floor, the API). */
export function lineView(line: Prisma.HospitalityOrderLineGetPayload<object>): LineView {
    return {
        id: line.id,
        productId: line.productId,
        name: line.name,
        unitPrice: line.unitPrice,
        taxRateBp: line.taxRateBp,
        quantity: line.quantity,
        modifiers: readModifiers(line.modifiers),
        note: line.note,
        course: line.course,
        held: line.held,
        seat: line.seat,
        remakeOf: line.remakeOf,
        station: line.station,
        status: line.status,
        discount: readDiscount(line.discount),
        sentAt: line.sentAt?.toISOString() ?? null,
        byName: line.byName,
        promoOff: line.promoOff,
        promoName: line.promoName,
        surcharge: line.surcharge,
        setOf: line.setOf,
        round: line.round,
        createdAt: line.createdAt instanceof Date ? line.createdAt.toISOString() : undefined,
        setName: line.setName
    };
}

/** A venue's rooms and tables and every order still open, with its totals. */
export async function readService(venueId: string): Promise<ServiceView> {
    const now = Date.now();
    const since = new Date(now - 12 * 3_600_000);
    const [rooms, orders, paid, pickups, bookings, areas, offers, shift, terms] = await Promise.all(
        [
            prisma.hospitalityRoom.findMany({
                where: { venueId },
                orderBy: [{ position: "asc" }, { createdAt: "asc" }],
                include: { tables: { orderBy: { createdAt: "asc" } } },
                take: 50
            }),
            prisma.hospitalityOrder.findMany({
                where: { venueId, status: { in: LIVE } },
                orderBy: { openedAt: "asc" },
                include: {
                    lines: { orderBy: { createdAt: "asc" } },
                    // The payments that stand: one voided on the check (lib/corrections) no longer pays it.
                    payments: {
                        where: STANDING,
                        select: {
                            id: true,
                            method: true,
                            amount: true,
                            rounding: true,
                            tip: true,
                            lineIds: true,
                            byName: true,
                            createdAt: true
                        },
                        orderBy: { createdAt: "asc" }
                    }
                },
                take: 500
            }),
            // One row per table: the newest check paid there in the last twelve hours (a service).
            prisma.hospitalityOrder.findMany({
                where: {
                    venueId,
                    status: "paid",
                    tableId: { not: null },
                    refunds: { none: { kind: "reopen" } },
                    closedAt: { gte: since }
                },
                orderBy: { closedAt: "desc" },
                distinct: ["tableId"],
                select: { id: true, tableId: true, ticketNo: true, total: true, closedAt: true },
                take: 500
            }),
            prisma.hospitalityOrder.findMany({
                where: {
                    venueId,
                    status: "paid",
                    pickupNo: { not: null },
                    collectedAt: null,
                    closedAt: { gte: since }
                },
                orderBy: { pickupNo: "asc" },
                select: { id: true, pickupNo: true, readyAt: true, ticketNo: true, total: true },
                take: 100
            }),
            // Bookings that may hold a table now.
            prisma.hospitalityReservation.findMany({
                where: {
                    venueId,
                    status: "booked",
                    OR: [{ tableId: { not: null } }, { roomId: { not: null } }],
                    at: { gte: new Date(now - HOLD_AFTER_MS), lte: new Date(now + HOLD_BEFORE_MS) }
                },
                orderBy: { at: "asc" },
                select: {
                    id: true,
                    status: true,
                    name: true,
                    partySize: true,
                    at: true,
                    tableId: true,
                    roomId: true
                },
                take: 200
            }),
            // Read with the floor, not after it: a venue with no areas answers none.
            prisma.hospitalityArea.findMany({
                where: { venueId },
                select: {
                    id: true,
                    name: true,
                    brand: true,
                    surchargeKind: true,
                    surchargeValue: true,
                    minimumSpend: true,
                    // Its own prices, and the hours it gave a product of its own ("not on the terrace after 16:00").
                    overrides: {
                        where: {
                            OR: [
                                { price: { not: null } },
                                { NOT: { schedule: { equals: Prisma.AnyNull } } }
                            ]
                        },
                        select: { productId: true, price: true, schedule: true },
                        take: 5000
                    }
                },
                take: 100
            }),
            prisma.hospitalityPromotion.findMany({
                where: { venueId, active: true, OR: [{ manual: true }, { code: { not: null } }] },
                select: { id: true, name: true, roles: true, manual: true, code: true },
                orderBy: { position: "asc" },
                take: 50
            }),
            prisma.hospitalityShift.findFirst({
                where: { venueId, closedAt: null },
                select: { id: true }
            }),
            prisma.hospitalityVenue.findUnique({
                where: { id: venueId },
                select: {
                    deliveryFee: true,
                    deliveryFreeOver: true,
                    deliveryMinimum: true,
                    timeZone: true,
                    country: true,
                    dayEndsAt: true
                }
            })
        ]
    );
    const deliveries = await briefsOf(
        orders.filter((o) => o.channel === "delivery").map((o) => o.id)
    );
    // A check reopened from a paid one: the tip it was paid with, offered again when it is charged.
    const reopenedFrom = orders.flatMap((o) => (o.reopenedFrom ? [o.reopenedFrom] : []));
    const formerTips = new Map(
        (reopenedFrom.length > 0
            ? await prisma.hospitalityPayment.groupBy({
                  by: ["orderId"],
                  where: { orderId: { in: reopenedFrom }, ...STANDING },
                  _sum: { tip: true }
              })
            : []
        ).map((r) => [r.orderId, r._sum.tip ?? 0])
    );
    // The customers named on open checks, for the name on each (a venue with none asks nothing).
    const customerIds = [...new Set(orders.flatMap((o) => (o.customerId ? [o.customerId] : [])))];
    const customers =
        customerIds.length > 0
            ? await prisma.hospitalityCustomer.findMany({
                  where: { id: { in: customerIds } },
                  select: { id: true, name: true }
              })
            : [];
    const customerName = new Map(customers.map((c) => [c.id, c.name]));
    const spendOfArea = new Map(areas.map((a) => [a.id, a.minimumSpend]));
    const spendOfTable = new Map(
        rooms.flatMap((r) =>
            r.tables.map((t) => [t.id, r.areaId ? (spendOfArea.get(r.areaId) ?? 0) : 0] as const)
        )
    );
    // A whole room booked (a private event) holds each of its tables, as a table's own booking does.
    const held = heldTables(
        withRoomBookings(
            bookings.map((b) => ({ ...b, at: b.at?.toISOString() ?? null })),
            rooms
        ),
        now
    );
    // A room closed or out of season is off the floor, unless a check is still open on one of its tables.
    const today = businessMonthDay(now, venueZone(terms ?? {}), terms?.dayEndsAt ?? 360);
    const liveTables = new Set(orders.flatMap((o) => (o.tableId ? [o.tableId] : [])));
    const shown = floorRooms(rooms, liveTables, today);
    const lastPaid = new Map(
        paid.map((o) => [
            o.tableId,
            {
                orderId: o.id,
                ticketNo: o.ticketNo,
                total: o.total,
                closedAt: (o.closedAt ?? new Date()).toISOString()
            }
        ])
    );
    return {
        rooms: shown.map((room) => ({
            id: room.id,
            name: room.name,
            areaId: room.areaId,
            tables: room.tables.map((t) => ({
                id: t.id,
                roomId: t.roomId,
                name: t.name,
                x: t.x,
                y: t.y,
                width: t.width,
                height: t.height,
                shape: t.shape,
                seats: t.seats,
                dirtySince: t.dirtySince?.toISOString() ?? null,
                lastPaid: lastPaid.get(t.id) ?? null,
                booking: held.get(t.id) ?? null
            }))
        })),
        orders: orders.map((order) => {
            const lines: LineView[] = order.lines.map(lineView);
            const discount = readDiscount(order.discount);
            return {
                id: order.id,
                tableId: order.tableId,
                label: order.label,
                status: order.status,
                covers: order.covers,
                waiterName: order.waiterName,
                waiterId: order.waiterId,
                staffId: order.staffId,
                note: order.note,
                noteTarget: readNoteTarget(order.noteTarget),
                openedAt: order.openedAt.toISOString(),
                discount,
                lines,
                totals: orderTotals(lines, discount, order.taxIncluded, order.serviceBp),
                minimumSpend: order.tableId ? (spendOfTable.get(order.tableId) ?? 0) : 0,
                serviceBp: order.serviceBp,
                promoCode: order.promoCode,
                promoIds: order.promoIds,
                voucherId: order.voucherId,
                // A cash rounding settles its part of the check like money does.
                paid: order.payments.reduce((sum, p) => sum + p.amount + p.rounding, 0),
                paidLineIds: order.payments.flatMap((p) => p.lineIds),
                payments: order.payments.map((p) => ({
                    id: p.id,
                    method: p.method,
                    amount: p.amount + p.rounding,
                    tip: p.tip,
                    lineIds: p.lineIds,
                    byName: p.byName,
                    at: p.createdAt.toISOString()
                })),
                formerTip: order.reopenedFrom ? (formerTips.get(order.reopenedFrom) ?? 0) : 0,
                version: order.version,
                updatedByName: order.updatedByName,
                pickupNo: order.pickupNo ?? null,
                readyAt: order.readyAt?.toISOString() ?? null,
                allergies: allergenList(order.allergies ?? []),
                channel: channelOf(order),
                areaId: order.tableId ? null : order.areaId,
                delivery: deliveries.get(order.id) ?? null,
                customer: order.customerId
                    ? { id: order.customerId, name: customerName.get(order.customerId) ?? "" }
                    : null,
                rewardKind: order.rewardKind ?? "",
                rewardLineId: order.rewardLineId ?? null
            };
        }),
        areas: areas.map(({ overrides, ...a }) => ({
            ...a,
            prices: pricesOf(overrides),
            hours: hoursOf(overrides)
        })),
        manualOffers: offers
            .filter((o) => o.manual)
            .map(({ id, name, roles }) => ({ id, name, roles })),
        offerCodes: offers.some((o) => o.code !== null),
        pickups: pickups.map((o) => ({
            id: o.id,
            pickupNo: o.pickupNo ?? 0,
            readyAt: o.readyAt?.toISOString() ?? null,
            ticketNo: o.ticketNo,
            total: o.total
        })),
        zone: venueZone(terms ?? {}),
        tillOpen: shift !== null,
        deliveryTerms: terms ? termsOf(terms) : undefined
    };
}

/**
 * The linked device opening a check, refused once it already holds as many
 * open checks as its admin allowed (`maxOpenTables`). Only a real device row
 * counts: a guest's QR order or a public booking acts as a device too, with
 * no row and no limit.
 * @returns The device id to store on the check, or null for anyone else.
 */
async function deviceUnderLimit(
    tx: Prisma.TransactionClient,
    venueId: string,
    actor: Actor
): Promise<string | null> {
    if (!actor.device) return null;
    // enigma: casts until the generated client carries maxOpenTables/deviceId.
    const device: { id: string; maxOpenTables: number | null } | null = await (
        tx.hospitalityDevice as any
    ).findFirst({
        where: { id: actor.id, venueId, revokedAt: null },
        select: { id: true, maxOpenTables: true }
    });
    if (!device) return null;
    if (device.maxOpenTables !== null) {
        const open: number = await (tx.hospitalityOrder as any).count({
            where: { venueId, deviceId: device.id, status: { in: [...LIVE] } }
        });
        if (open >= device.maxOpenTables)
            throw new HospitalityRefusal("devices.limits.openTablesReached", {
                max: device.maxOpenTables
            });
    }
    return device.id;
}

/**
 * Opens an order, or answers the one already open at that table: two waiters
 * tapping the same free table at once end up on the same order, not two.
 */
export async function openOrder(input: OpenOrderInput, actor: Actor): Promise<string> {
    ownVenue(actor, input.venueId);
    // A delivery is taken to the customer: never at a table.
    if (input.delivery && input.tableId) throw new HospitalityRefusal("delivery.atTable");
    const existing = await prisma.hospitalityOrder.findUnique({
        where: { id: input.id },
        select: { id: true, venueId: true }
    });
    if (existing) {
        ownVenue(actor, existing.venueId);
        return existing.id;
    }
    // The area its table sells at, stored on the check for the reports and offers by area.
    let tableArea: string | null = null;
    if (input.tableId) {
        const table = await prisma.hospitalityTable.findFirst({
            where: { id: input.tableId, room: { venueId: input.venueId } },
            select: { id: true, room: { select: { areaId: true } } }
        });
        if (!table) throw new HospitalityRefusal("orders.tableGone");
        tableArea = table.room?.areaId ?? null;
        const open = await prisma.hospitalityOrder.findFirst({
            where: { tableId: input.tableId, status: { in: LIVE } },
            select: { id: true }
        });
        if (open) return open.id;
    }
    let made: boolean;
    try {
        made = await createOrder(input, actor, tableArea);
    } catch (caught) {
        // Another device opened this table a moment ago: both end up on that order.
        if (
            !(caught instanceof Prisma.PrismaClientKnownRequestError && caught.code === "P2002") ||
            !input.tableId
        )
            throw caught;
        const open = await prisma.hospitalityOrder.findFirst({
            where: { tableId: input.tableId, status: { in: LIVE } },
            select: { id: true }
        });
        if (!open) throw caught;
        return open.id;
    }
    if (!made && input.tableId) {
        // Skipped rather than refused: the insert skips a row any unique index already has, and the
        // table's one live check is one. Unless it was this id (a replay), another device opened the
        // table a moment ago, and both end up on that order rather than on an id that was never stored.
        const stored = await prisma.hospitalityOrder.findUnique({
            where: { id: input.id },
            select: { id: true }
        });
        if (!stored) {
            const open = await prisma.hospitalityOrder.findFirst({
                where: { tableId: input.tableId, status: { in: LIVE } },
                select: { id: true }
            });
            if (!open) throw new HospitalityRefusal("orders.changed");
            return open.id;
        }
    }
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "orders" });
    return input.id;
}

/** Whether this call stored the order (false: skipped as a duplicate of a row already there). */
function createOrder(
    input: OpenOrderInput,
    actor: Actor,
    tableArea: string | null
): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
        const venue = await tx.hospitalityVenue.findUnique({
            where: { id: input.venueId },
            select: { pricesIncludeTax: true, serviceBp: true, archivedAt: true }
        });
        // An archived venue sells nothing more; its history stays where it is.
        if (venue?.archivedAt) throw new HospitalityRefusal("venues.archived");
        const device = await deviceUnderLimit(tx, input.venueId, actor);
        // A takeaway gets the venue's next number of the day. A replay of an open already stored
        // takes no number; two replays racing may skip one, never share one.
        // A brand is one of this venue's delivery-only areas; a table's check takes its room's area.
        const brand = input.areaId
            ? await tx.hospitalityArea.findFirst({
                  where: { id: input.areaId, venueId: input.venueId, brand: true },
                  select: { id: true }
              })
            : null;
        if (input.areaId && !brand) throw new HospitalityRefusal("brands.gone");
        const areaId = brand?.id ?? tableArea;
        const pickupNo =
            input.takeaway &&
            !input.delivery &&
            !input.tableId &&
            !(await tx.hospitalityOrder.findUnique({
                where: { id: input.id },
                select: { id: true }
            }))
                ? await nextNumber(tx, pickupKey(input.venueId, new Date()))
                : null;
        const made = await tx.hospitalityOrder.createMany({
            data: [
                {
                    id: input.id,
                    venueId: input.venueId,
                    tableId: input.tableId,
                    // Which linked device opened it, so its open-tables limit counts it.
                    ...({ deviceId: device } as object),
                    areaId,
                    label:
                        input.label ||
                        input.delivery?.name ||
                        (pickupNo === null ? "" : pickupLabel(pickupNo)),
                    channel: input.delivery ? "delivery" : "",
                    pickupNo,
                    covers: input.covers,
                    waiterId: actor.device ? null : actor.id,
                    staffId: actor.staffId ?? null,
                    waiterName: actor.name,
                    updatedByName: actor.name,
                    taxIncluded: venue?.pricesIncludeTax ?? true,
                    // Copied like the tax mode: a later change never changes an open check. Takeaways pay none.
                    serviceBp: input.tableId ? (venue?.serviceBp ?? 0) : 0
                }
            ],
            skipDuplicates: true
        });
        if (made.count > 0) {
            // Guests sitting down at a table left to clean: it was clean enough for them.
            if (input.tableId)
                await tx.hospitalityTable.updateMany({
                    where: { id: input.tableId, dirtySince: { not: null } },
                    data: { dirtySince: null }
                });
            if (input.delivery)
                await openDelivery(tx, {
                    orderId: input.id,
                    venueId: input.venueId,
                    details: input.delivery
                });
            await audit(tx, actor, {
                venueId: input.venueId,
                orderId: input.id,
                kind: "order.open",
                payload: {
                    tableId: input.tableId,
                    label: input.label,
                    covers: input.covers,
                    pickupNo,
                    delivery: Boolean(input.delivery),
                    ...(brand ? { brandId: brand.id } : {})
                }
            });
        }
        return made.count > 0;
    });
}

async function paidInClosedShift(orderId: string): Promise<boolean> {
    const payments = await prisma.hospitalityPayment.findMany({
        where: { orderId, shiftId: { not: null } },
        select: { shiftId: true }
    });
    const shifts = [...new Set(payments.flatMap((p) => (p.shiftId ? [p.shiftId] : [])))];
    if (shifts.length === 0) return false;
    return (
        (await prisma.hospitalityShift.count({
            where: { id: { in: shifts }, closedAt: { not: null } }
        })) > 0
    );
}

async function liveOrder(orderId: string, actor: Actor) {
    const order = await prisma.hospitalityOrder.findUnique({
        where: { id: orderId },
        select: {
            id: true,
            venueId: true,
            status: true,
            taxIncluded: true,
            tableId: true,
            areaId: true,
            serviceBp: true,
            channel: true
        }
    });
    if (!order) throw new HospitalityRefusal("orders.gone");
    ownVenue(actor, order.venueId);
    if (!LIVE.includes(order.status)) throw new HospitalityRefusal("orders.closed");
    return order;
}

/** Whether a stored line has an option made at another station, which is a line of its own tied to it. */
function hasStationOption(raw: unknown): boolean {
    return readModifiers(raw).some((m) => Boolean(m.station) && !m.remove);
}

/** A line as it is written; its options as the JSON the column stores. */
type NewLine = Prisma.HospitalityOrderLineCreateManyInput;
const asJson = (value: readonly object[]) => value as unknown as Prisma.InputJsonValue;

/**
 * Adds lines at the menu's price for the order's venue. A line id already
 * stored is skipped, so a replay adds nothing. A product that is sold out or
 * gone is refused by name, so the waiter can tell the table. Adding never
 * needs the version the device saw: two waiters adding to one table both land.
 */
/** The longest a round waits offline and still counts as taken when it was. */
const OFFLINE_ROUND_MS = 12 * 60 * 60 * 1000;

export async function addLines(input: AddLinesInput, actor: Actor): Promise<void> {
    const order = await liveOrder(input.orderId, actor);
    // The dishes chosen in set menus are read with the products: their names, stations and sold-out marks.
    const ids = [
        ...new Set(
            input.lines.flatMap((l) => [...(l.productId ? [l.productId] : []), ...(l.set ?? []).map((p) => p.productId)])
        )
    ];
    const [products, area, stored, venue, route] = await Promise.all([
        inVenueCatalog(order.venueId, () => prisma.hospitalityProduct.findMany({
            where: { id: { in: ids } },
            include: { category: { select: { station: true, schedule: true, modifierSets: true } } }
        })),
        areaOfOrder(prisma, order),
        prisma.hospitalityOrderLine.findMany({
            where: { id: { in: input.lines.map((l) => l.id) } },
            select: { id: true }
        }),
        prisma.hospitalityVenue.findUnique({
            where: { id: order.venueId },
            select: { taxRates: true, timeZone: true, country: true, soldOutOptions: true }
        }),
        // The product's route (kitchen, bar, served directly) made a station for the room the table is in (model/stations).
        routerFor(prisma, order.venueId, order.tableId)
    ]);
    // A round that waited offline is priced, offered and timed as of when it was taken.
    // The device's clock is not believed ahead of the server's, nor further back than a shift.
    const now = Date.now();
    const takenAt = new Date(Math.min(now, Math.max(input.offlineAt ?? now, now - OFFLINE_ROUND_MS)));
    const clock = clockAt(takenAt, venueZone(venue ?? {}));
    // The shared option groups the products use, in one query.
    const library = await inVenueCatalog(order.venueId, () => sharedGroups(products.flatMap(setRefsOf)));
    // Catalog (at today's price, model/menu-days) -> venue -> area, in one query per layer (lib/pricing).
    const items = await itemsInArea(
        prisma,
        order.venueId,
        area,
        products.map((p) => ({ ...p, price: priceAt(p.price, readDayPrices(p.dayPrices), clock) }))
    );
    const channel = channelOf(order);
    const rates = readRates(venue?.taxRates);
    const known = new Set(stored.map((s) => s.id));
    const fresh = input.lines.filter((l) => !known.has(l.id));
    if (fresh.length === 0) return;
    const product = new Map(products.map((p) => [p.id, p]));
    const groupsOf = (raw: unknown) => {
        const groups = z.array(modifierGroupSchema).safeParse(raw ?? []);
        return groups.success ? groups.data : [];
    };
    // An option sold out at this venue is refused by name; an option's own price in the area, else the venue, wins.
    const context: ChoiceContext = {
        soldOut: new Set(venue?.soldOutOptions ?? []),
        priceKeys: [...(area ? [area.id] : []), order.venueId]
    };
    const allGroupsOf = (p: (typeof products)[number], price: number) => {
        const buffet = readBuffet(p.buffet);
        const tiers = buffet ? tierGroup(buffet, price) : null;
        return [
            ...(tiers ? [tiers] : []),
            ...withShared(groupsOf(p.modifiers), setRefsOf(p), library)
        ];
    };
    // A dish of a set menu as the venue (and the table's area) has it now: a dish sold out refuses that choice.
    const dishOf = (productId: string): SetDish | undefined => {
        const p = product.get(productId);
        const item = p ? items.get(p.id) : undefined;
        return p && item
            ? {
                  id: p.id,
                  name: p.name,
                  available: item.available,
                  station: route(p.station ?? p.category.station),
                  modifiers: groupsOf(p.modifiers)
              }
            : undefined;
    };
    // An item typed at the till: its name and price are the waiter's, its tax rate the venue's.
    const customRow = (line: AddLinesInput["lines"][number]): NewLine => {
        const custom = line.custom!;
        const taxRateBp = customRateBp(venue ?? {}, custom.taxClass);
        if (taxRateBp === null) throw new HospitalityRefusal("orders.customRate");
        const unitPrice = line.price!;
        return {
            id: line.id,
            orderId: order.id,
            productId: null,
            name: custom.name,
            unitPrice,
            surcharge: surchargeOf(unitPrice, line.quantity, area),
            taxRateBp,
            quantity: line.quantity,
            modifiers: asJson([]),
            note: line.note,
            course: line.course,
            held: line.held ?? false,
            seat: line.seat,
            station: route(custom.route),
            byName: actor.name
        };
    };
    const rows = fresh.flatMap((line): NewLine[] => {
        if (line.custom) return [customRow(line)];
        const p = product.get(line.productId!);
        const item = p ? items.get(p.id) : undefined;
        if (!p || !item) throw new HospitalityRefusal("orders.soldOut");
        // Named, so the waiter takes that one off and sends the rest: the round stays on their screen.
        if (!item.available) throw new HospitalityRefusal("orders.soldOutNamed", { name: p.name });
        if (
            !item.listed ||
            !onSaleNow(
                readSchedule(p.schedule),
                readSchedule(p.category.schedule),
                clock,
                channel,
                item.hours
            )
        )
            throw new HospitalityRefusal("orders.unavailableNamed", { name: p.name });
        const setMenu = readSetMenu(p.setMenu);
        if (setMenu) return setRows(line, p, item.price, setMenu);
        if ((line.set ?? []).length > 0) throw new HospitalityRefusal("orders.modifiers");
        // The price of each chosen option comes from the product, never from the device,
        // and a line missing a required choice (or with too many) is refused.
        const choice = chooseModifiers(
            allGroupsOf(p, item.price),
            line.modifierIds,
            context,
            line.modifierTexts
        );
        if (!choice.ok)
            throw choice.soldOut
                ? new HospitalityRefusal("orders.soldOutNamed", { name: choice.soldOut })
                : new HospitalityRefusal("orders.modifiers");
        const modifiers = choice.modifiers;
        // A buffet's line carries the price per person and never goes to a station: its rounds do.
        const buffet = readBuffet(p.buffet);
        // A product priced at sale takes the amount typed at the till; every other price is the menu's, never the device's.
        if (p.openPrice && line.price === undefined)
            throw new HospitalityRefusal("orders.openPriceNeeded", { name: p.name });
        const unitPrice = p.openPrice ? line.price! : item.price;
        return [
            {
                id: line.id,
                orderId: order.id,
                productId: p.id,
                name: p.name,
                unitPrice,
                surcharge: surchargeOf(
                    unitWithModifiers({ unitPrice, modifiers }),
                    line.quantity,
                    area
                ),
                // The venue's rate for the product's class, copied: a later rate change never changes this line.
                taxRateBp: effectiveRate(p, rates),
                quantity: line.quantity,
                modifiers: asJson(modifiers),
                note: line.note,
                course: line.course,
                held: line.held ?? false,
                seat: line.seat,
                station: route(p.station ?? p.category.station),
                ...(buffet ? { status: SET_STATUS } : {}),
                byName: actor.name
            },
            ...optionRows(line, p, modifiers)
        ];
    });
    /**
     * An option made at a station of its own (the fries of a burger at the
     * fryer): a line there at no charge, tied to its dish like a set menu's,
     * so it fires, is bumped and comes off with it. Its id is derived from
     * the dish's and the option's, so a replay finds it stored.
     */
    function optionRows(
        line: AddLinesInput["lines"][number],
        p: (typeof products)[number],
        modifiers: readonly ChosenModifier[]
    ): NewLine[] {
        const own = route(p.station ?? p.category.station);
        return modifiers.flatMap((m) => {
            if (!m.station || m.remove || !m.id) return [];
            const station = route(m.station);
            if (station === own) return [];
            return [
                {
                    id: childId(line.id, m.id),
                    orderId: order.id,
                    productId: null,
                    // An "Other" carries its words to the station that makes it.
                    name: m.text ? `${m.name}: ${m.text}` : m.name,
                    unitPrice: 0,
                    surcharge: 0,
                    taxRateBp: effectiveRate(p, rates),
                    quantity: line.quantity * (m.count ?? 1),
                    modifiers: [],
                    note: line.note,
                    course: line.course,
                    held: line.held ?? false,
                    seat: line.seat,
                    station,
                    setOf: line.id,
                    setName: p.name,
                    byName: actor.name
                }
            ];
        });
    }
    /**
     * A set menu: one line at the set price (the venue's, or the area's), with
     * the dishes chosen and their supplements as its options, taxed at the set
     * product's own class; then one line per dish, at no charge, at the dish's
     * station and in the course the set menu gives it, so each fires, is
     * bumped and is served like any dish. The dish lines carry the ids the
     * device made, so a replay finds them stored with the set menu's line.
     */
    function setRows(
        line: AddLinesInput["lines"][number],
        p: (typeof products)[number],
        price: number,
        setMenu: NonNullable<ReturnType<typeof readSetMenu>>
    ): NewLine[] {
        const choice = chooseSet(setMenu, line.set ?? [], dishOf, clock.day);
        if (!choice.ok) {
            if (choice.problem === "soldOut")
                throw new HospitalityRefusal("orders.soldOutNamed", {
                    name: choice.name ?? p.name
                });
            throw new HospitalityRefusal("setMenu.refused.incomplete", { name: p.name });
        }
        // A group menu is sold from its minimum of people.
        if (line.quantity < (setMenu.minQuantity ?? 1))
            throw new HospitalityRefusal("setMenu.refused.minimum", {
                name: p.name,
                count: setMenu.minQuantity ?? 1
            });
        // The set menu's own options (a wine pairing), priced like any line's.
        const own = chooseModifiers(
            withShared(groupsOf(p.modifiers), setRefsOf(p), library),
            line.modifierIds,
            context
        );
        if (!own.ok)
            throw own.soldOut
                ? new HospitalityRefusal("orders.soldOutNamed", { name: own.soldOut })
                : new HospitalityRefusal("orders.modifiers");
        const headModifiers = [...choice.supplements, ...own.modifiers];
        const head = {
            id: line.id,
            orderId: order.id,
            productId: p.id,
            name: p.name,
            unitPrice: price,
            surcharge: surchargeOf(
                unitWithModifiers({ unitPrice: price, modifiers: headModifiers }),
                line.quantity,
                area
            ),
            taxRateBp: effectiveRate(p, rates),
            quantity: line.quantity,
            modifiers: asJson(headModifiers),
            note: line.note,
            course: 0,
            seat: line.seat,
            station: route(p.station ?? p.category.station),
            status: SET_STATUS,
            byName: actor.name
        };
        const dishes = choice.dishes.map((dish) => ({
            id: dish.id,
            orderId: order.id,
            productId: dish.productId,
            name: dish.name,
            unitPrice: 0,
            surcharge: 0,
            taxRateBp: head.taxRateBp,
            quantity: line.quantity,
            modifiers: asJson(dish.modifiers),
            note: line.note,
            course: dish.course,
            seat: line.seat,
            station: dish.station,
            setOf: line.id,
            setName: p.name,
            byName: actor.name
        }));
        return [head, ...dishes];
    }
    const added = await prisma.$transaction(async (tx) => {
        await touchOrder(tx, order.id, actor);
        const made = await tx.hospitalityOrderLine.createMany({ data: rows.map((row) => ({ ...row, createdAt: takenAt })), skipDuplicates: true });
        if (made.count > 0) {
            await repriceOrder(tx, order.id);
            await audit(tx, actor, {
                venueId: order.venueId,
                orderId: order.id,
                kind: "lines.add",
                payload: {
                    lines: rows.map((r) => ({
                        id: r.id,
                        name: r.name,
                        quantity: r.quantity,
                        unitPrice: r.unitPrice,
                        ...(r.setOf ? { setOf: r.setOf } : {})
                    }))
                }
            });
        }
        return made.count;
    });
    if (added > 0)
        publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
}

/** The buffet on a check: its product, its config and its lines (the people on it). Refused when it is not on the check. */
async function buffetOn(
    db: Prisma.TransactionClient | typeof prisma,
    orderId: string,
    buffetId: string
) {
    const [product, heads] = await Promise.all([
        inOrderCatalog(orderId, () => db.hospitalityProduct.findUnique({
            where: { id: buffetId },
            select: { id: true, name: true, buffet: true, taxRateBp: true, taxClass: true }
        })),
        db.hospitalityOrderLine.findMany({
            where: { orderId, productId: buffetId, status: SET_STATUS },
            select: { id: true, quantity: true, createdAt: true },
            orderBy: { createdAt: "asc" }
        })
    ]);
    const buffet = product ? readBuffet(product.buffet) : null;
    if (!product || !buffet || heads.length === 0)
        throw new HospitalityRefusal("buffet.notOnCheck");
    return { product, buffet, heads };
}

/**
 * A buffet round: the dishes the table chose, at no charge, each at its own
 * station, checked against the buffet's limits (time, rounds, the wait
 * between them, dishes per person) under the check's lock, so two devices
 * sending at once cannot both take the last round. Fired at once; answers
 * the lines fired for their station orders to print. A replay adds nothing.
 */
export async function addBuffetRound(input: BuffetRoundInput, actor: Actor): Promise<string[]> {
    const order = await liveOrder(input.orderId, actor);
    const stored = await prisma.hospitalityOrderLine.count({
        where: { id: { in: input.lines.map((l) => l.id) } }
    });
    if (stored > 0) return [];
    const ids = [...new Set(input.lines.map((l) => l.productId))];
    const [products, area, venue, route] = await Promise.all([
        inVenueCatalog(order.venueId, () => prisma.hospitalityProduct.findMany({
            where: { id: { in: ids } },
            include: { category: { select: { station: true, schedule: true, modifierSets: true } } }
        })),
        areaOfTable(prisma, order.tableId),
        prisma.hospitalityVenue.findUnique({
            where: { id: order.venueId },
            select: { taxRates: true, soldOutOptions: true }
        }),
        routerFor(prisma, order.venueId, order.tableId)
    ]);
    const items = await itemsInArea(prisma, order.venueId, area, products);
    const library = await inVenueCatalog(order.venueId, () => sharedGroups(products.flatMap(setRefsOf)));
    const context: ChoiceContext = { soldOut: new Set(venue?.soldOutOptions ?? []), priceKeys: [] };
    const rates = readRates(venue?.taxRates);
    const byId = new Map(products.map((p) => [p.id, p]));
    const added = await prisma.$transaction(async (tx) => {
        await touchOrder(tx, order.id, actor);
        const {
            product: buffetProduct,
            buffet,
            heads
        } = await buffetOn(tx, order.id, input.buffetId);
        const last = await tx.hospitalityOrderLine.findFirst({
            where: { orderId: order.id, setOf: heads[0]!.id, round: { gt: 0 } },
            orderBy: { round: "desc" },
            select: { round: true, createdAt: true }
        });
        const lines = input.lines.map((line) => {
            const p = byId.get(line.productId);
            const item = p ? items.get(p.id) : undefined;
            if (!p || !item) throw new HospitalityRefusal("orders.soldOut");
            if (!item.available || !item.listed)
                throw new HospitalityRefusal("orders.soldOutNamed", { name: p.name });
            return { line, p };
        });
        const check = checkRound(
            buffet,
            {
                people: heads.reduce((sum, h) => sum + h.quantity, 0),
                startedAt: heads[0]!.createdAt.getTime(),
                rounds: last?.round ?? 0,
                lastRoundAt: last?.createdAt.getTime() ?? null,
                now: Date.now()
            },
            lines.map(({ line, p }) => ({ product: p, quantity: line.quantity }))
        );
        if (!check.ok) {
            const outside =
                check.problem === "item"
                    ? lines.find(
                          ({ p }) =>
                              !(
                                  buffet.productIds.includes(p.id) ||
                                  buffet.categoryIds.includes(p.categoryId)
                              )
                      )?.p.name
                    : undefined;
            throw new HospitalityRefusal(`buffet.refused.${check.problem}` as HospitalityKey, {
                minutes: check.minutes ?? 0,
                count: check.limit ?? 0,
                name: outside ?? ""
            });
        }
        const rows = lines.map(({ line, p }) => {
            // Options inside a buffet are free: they say how the dish is made, never what it costs.
            const choice = chooseModifiers(
                withShared(
                    z
                        .array(modifierGroupSchema)
                        .catch([])
                        .parse(p.modifiers ?? []),
                    setRefsOf(p),
                    library
                ),
                line.modifierIds,
                context
            );
            if (!choice.ok)
                throw choice.soldOut
                    ? new HospitalityRefusal("orders.soldOutNamed", { name: choice.soldOut })
                    : new HospitalityRefusal("orders.modifiers");
            return {
                id: line.id,
                orderId: order.id,
                productId: p.id,
                name: p.name,
                unitPrice: 0,
                surcharge: 0,
                taxRateBp: effectiveRate(buffetProduct, rates),
                quantity: line.quantity,
                modifiers: asJson(choice.modifiers.map((m) => ({ ...m, price: 0 }))),
                note: line.note,
                course: 0,
                seat: line.seat,
                station: route(p.station ?? p.category.station),
                setOf: heads[0]!.id,
                setName: buffetProduct.name,
                round: check.round,
                byName: actor.name
            };
        });
        const made = await tx.hospitalityOrderLine.createMany({ data: rows, skipDuplicates: true });
        await audit(tx, actor, {
            venueId: order.venueId,
            orderId: order.id,
            kind: "buffet.round",
            payload: {
                round: check.round,
                lines: rows.map((r) => ({ id: r.id, name: r.name, quantity: r.quantity }))
            }
        });
        return made.count > 0 ? rows.map((r) => r.id) : [];
    });
    if (added.length === 0) return [];
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
    return fireLines(order.id, null, actor, false, added);
}

/** Leftovers on a buffet: one line at its charge per piece, served as it is added. A replay adds nothing. */
export async function addBuffetWaste(
    input: BuffetWasteInput,
    label: (name: string) => string,
    actor: Actor
): Promise<void> {
    const order = await liveOrder(input.orderId, actor);
    const venue = await prisma.hospitalityVenue.findUnique({
        where: { id: order.venueId },
        select: { taxRates: true }
    });
    const added = await prisma.$transaction(async (tx) => {
        await touchOrder(tx, order.id, actor);
        const { product, buffet } = await buffetOn(tx, order.id, input.buffetId);
        if (buffet.wasteCharge === 0) throw new HospitalityRefusal("buffet.refused.noWaste");
        const at = new Date();
        const made = await tx.hospitalityOrderLine.createMany({
            data: [
                {
                    id: input.id,
                    orderId: order.id,
                    productId: null,
                    name: label(product.name).slice(0, 120),
                    unitPrice: buffet.wasteCharge,
                    taxRateBp: effectiveRate(product, readRates(venue?.taxRates)),
                    quantity: input.pieces,
                    station: DIRECT,
                    status: "served",
                    sentAt: at,
                    servedAt: at,
                    byName: actor.name
                }
            ],
            skipDuplicates: true
        });
        if (made.count > 0) {
            await repriceOrder(tx, order.id);
            await audit(tx, actor, {
                venueId: order.venueId,
                orderId: order.id,
                kind: "buffet.waste",
                payload: {
                    id: input.id,
                    pieces: input.pieces,
                    total: wasteTotal(buffet, input.pieces)
                }
            });
        }
        return made.count;
    });
    if (added > 0)
        publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
}

/**
 * The lines to hold back when a course is fired by prep time, as the time each
 * is released at and the ids released then. Nothing waits unless a station of
 * the lines has the setting on and a product has a prep time. A part of a
 * dish made at another station (no product of its own) takes its dish's time,
 * so the parts of a dish are released together.
 */
async function staggered(
    tx: Prisma.TransactionClient,
    venueId: string,
    lines: ReadonlyArray<{
        id: string;
        course: number;
        station: string;
        productId: string | null;
        setOf: string | null;
    }>,
    sentAt: Date
): Promise<Map<number, string[]>> {
    const out = new Map<number, string[]>();
    if (lines.length < 2) return out;
    const fires = await fireByPrepFor(tx, venueId);
    if (!lines.some((l) => fires(l.station))) return out;
    const ids = [...new Set(lines.flatMap((l) => (l.productId ? [l.productId] : [])))];
    const rows =
        ids.length > 0
            ? await inVenueCatalog(venueId, () => tx.hospitalityProduct.findMany({
                  where: { id: { in: ids } },
                  select: { id: true, prepMinutes: true }
              }))
            : [];
    const prep = new Map(rows.map((r) => [r.id, readPrepMinutes(r.prepMinutes)]));
    const own = new Map(
        lines.map((l) => [l.id, l.productId ? (prep.get(l.productId) ?? null) : null])
    );
    const times = releaseTimes(
        lines.map((l) => ({
            id: l.id,
            course: l.course,
            prepMinutes: own.get(l.id) ?? (l.setOf ? (own.get(l.setOf) ?? null) : null),
            fire: fires(l.station)
        })),
        sentAt
    );
    for (const [id, at] of times) {
        if (at.getTime() <= sentAt.getTime()) continue;
        out.set(at.getTime(), [...(out.get(at.getTime()) ?? []), id]);
    }
    return out;
}

/**
 * Fires what is still pending ("marchar"): all of it, or one course. With
 * `hold`, later courses stay pending for "Fire next" (model/courses). Answers
 * the lines this call fired, so their station orders print once; a retry
 * finds nothing pending and fires (and prints) nothing. With `only`, just those
 * of its lines still pending (a guest's round accepted: the waiter's own lines
 * not sent yet stay theirs to send).
 */
export async function fireLines(
    orderId: string,
    course: number | null,
    actor: Actor,
    hold = false,
    only?: readonly string[]
): Promise<string[]> {
    const order = await liveOrder(orderId, actor);
    const sentAt = new Date();
    const language = await ticketLanguage();
    const fired = await prisma.$transaction(async (tx) => {
        await touchOrder(tx, orderId, actor);
        // Read under the order's lock, so a second till firing at once finds them sent.
        const lines = await tx.hospitalityOrderLine.findMany({
            where: { orderId, status: { not: "void" } },
            select: {
                id: true,
                course: true,
                held: true,
                status: true,
                setOf: true,
                station: true,
                productId: true
            }
        });
        const picked = only ? new Set(only) : null;
        const going = lines.filter((l) =>
            picked
                ? picked.has(l.id) && l.status === "pending"
                : course === null
                  ? firesNow(l, lines, hold)
                  : l.status === "pending" && l.course === course
        );
        const ids = going.map((l) => l.id);
        if (ids.length === 0) return ids;
        // A delivery below the venue's minimum order is not cooked yet: the check says what is missing.
        if (order.channel === "delivery") await checkMinimum(tx, orderId);
        // A line nobody prepares (a caña, a tapa from the counter) is served as it is sent: no ticket, no screen.
        const direct = going.filter((l) => l.station === DIRECT).map((l) => l.id);
        const modeOf = await prepModesFor(tx, order.venueId);
        // A line whose station only prints is handled once its ticket is out: no screen, no pass. Never
        // marked ready (nobody said it was), so it leaves the station's prep times alone.
        const printed = going
            .filter((l) => l.station !== DIRECT && modeOf(l.station) !== "screen")
            .map((l) => l.id);
        const made = ids.filter((id) => !direct.includes(id) && !printed.includes(id));
        if (made.length > 0)
            await tx.hospitalityOrderLine.updateMany({
                where: { id: { in: made }, status: "pending" },
                data: { status: "sent", sentAt }
            });
        // Fire by prep time: a shorter dish of the course waits so they finish together. Stored, never a timer.
        for (const [at, lineIds] of await staggered(
            tx,
            order.venueId,
            going.filter((l) => made.includes(l.id)),
            sentAt
        ))
            await tx.hospitalityOrderLine.updateMany({
                where: { id: { in: lineIds }, status: "sent" },
                data: { releaseAt: new Date(at) }
            });
        if (printed.length > 0)
            await tx.hospitalityOrderLine.updateMany({
                where: { id: { in: printed }, status: "pending" },
                data: { status: "served", sentAt, servedAt: sentAt }
            });
        if (direct.length > 0) {
            await tx.hospitalityOrderLine.updateMany({
                where: { id: { in: direct }, status: "pending" },
                data: { status: "served", sentAt, readyAt: sentAt, servedAt: sentAt }
            });
            // A takeaway of only such things is ready to hand over at once; one with a printed dish is
            // still being cooked from the paper, so its number is called by hand.
            if (printed.length === 0) await callWhenReady(tx, [orderId], actor, order.venueId);
        }
        // A set menu is under way once its first dish is: from then on it keeps its price, like a line sent.
        const sets = [...new Set(going.flatMap((l) => (l.setOf ? [l.setOf] : [])))];
        if (sets.length > 0)
            await tx.hospitalityOrderLine.updateMany({
                where: { id: { in: sets }, orderId, sentAt: null },
                data: { sentAt }
            });
        // The stations' paper is owed from here: written with the send, so it outlives a crash.
        await enqueuePrint(tx, {
            venueId: order.venueId,
            orderId,
            lineIds: ids.filter((id) => !direct.includes(id)),
            actor,
            language
        });
        await audit(tx, actor, {
            venueId: order.venueId,
            orderId,
            kind: "lines.send",
            payload: { course, hold, count: ids.length }
        });
        // A delivery cooked from the paper is not ready the moment it prints: the dispatcher moves it on.
        if (order.channel === "delivery" && printed.length === 0)
            await kitchenMoves(tx, [orderId], actor, order.venueId);
        return ids;
    });
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "kitchen" });
    events.orderSent(orderId, order.venueId, fired.length, sentAt);
    // Sent is when its stock leaves (lib/stock); never in the way of the kitchen.
    if (fired.length > 0) await takeStock(order.venueId, { lineIds: fired }, actor);
    return fired;
}

/**
 * A sent line made again at no charge - sent back, dropped, wrong: a new line
 * at the same station, course and seat, priced at zero with its options, sent
 * at once, and the reason on record. The new line's id comes from the device,
 * so a retry makes one remake. Answers its check and the line fired (none on
 * a retry), for its station order to print.
 */
export async function remakeLine(
    input: RemakeInput,
    actor: Actor
): Promise<{ orderId: string; fired: string[] }> {
    const line = await prisma.hospitalityOrderLine.findUnique({ where: { id: input.lineId } });
    if (!line) throw new HospitalityRefusal("orders.gone");
    const order = await liveOrder(line.orderId, actor);
    // A set menu's own line is never made: its dishes are, each remade on its own.
    if (line.status === "pending" || line.status === "void" || line.status === SET_STATUS)
        throw new HospitalityRefusal("remake.notSent");
    // At a station that only prints, the remake is its ticket and nothing waits on a screen.
    const sentAt = new Date();
    const printOnly = (await prepModesFor(prisma, order.venueId))(line.station) === "print";
    const language = await ticketLanguage();
    const made = await prisma.$transaction(async (tx) => {
        await touchOrder(tx, order.id, actor);
        const created = await tx.hospitalityOrderLine.createMany({
            data: [
                {
                    id: input.id,
                    orderId: order.id,
                    productId: line.productId,
                    name: line.name,
                    unitPrice: 0,
                    taxRateBp: line.taxRateBp,
                    quantity: line.quantity,
                    modifiers: readModifiers(line.modifiers).map((m) => ({
                        name: m.name,
                        price: 0
                    })),
                    note: line.note,
                    course: line.course,
                    seat: line.seat,
                    station: line.station,
                    status: printOnly ? "served" : "sent",
                    sentAt,
                    servedAt: printOnly ? sentAt : null,
                    remakeOf: line.id,
                    // A dish of a set menu stays the set menu's: off the bill, and named for the kitchen.
                    setOf: line.setOf,
                    setName: line.setName,
                    byName: actor.name
                }
            ],
            skipDuplicates: true
        });
        if (created.count === 0) return false;
        if (line.station !== DIRECT)
            await enqueuePrint(tx, { venueId: order.venueId, orderId: order.id, lineIds: [input.id], actor, language });
        await audit(tx, actor, {
            venueId: order.venueId,
            orderId: order.id,
            subjectId: input.id,
            kind: "line.remake",
            payload: {
                reason: input.reason,
                of: line.id,
                name: line.name,
                quantity: line.quantity,
                unitPrice: line.unitPrice
            }
        });
        return true;
    });
    if (!made) return { orderId: order.id, fired: [] };
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "kitchen" });
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
    // Made again: its stock leaves again, as waste with the remake's reason.
    await takeStock(order.venueId, { lineIds: [input.id] }, actor, "waste", input.reason);
    return { orderId: order.id, fired: [input.id] };
}

/**
 * A line moved to another guest's seat (0 = shared), sent or not, so the
 * bill can be split by seat after the kitchen already has it. Prices and
 * the kitchen are untouched; the same seat again changes nothing.
 */
export async function setLineSeat(input: LineSeatInput, actor: Actor): Promise<void> {
    const line = await prisma.hospitalityOrderLine.findUnique({
        where: { id: input.lineId },
        select: { id: true, orderId: true, status: true, seat: true, modifiers: true }
    });
    if (!line || line.status === "void") throw new HospitalityRefusal("orders.gone");
    const order = await liveOrder(line.orderId, actor);
    if (line.seat === input.seat) return;
    await prisma.$transaction(async (tx) => {
        await touchOrder(tx, order.id, actor);
        await tx.hospitalityOrderLine.update({
            where: { id: line.id },
            data: { seat: input.seat }
        });
        // A set menu's dishes are the same guest's.
        // As do the lines of a dish's options made at another station.
        if (line.status === SET_STATUS || hasStationOption(line.modifiers))
            await tx.hospitalityOrderLine.updateMany({
                where: { orderId: order.id, setOf: line.id },
                data: { seat: input.seat }
            });
        await audit(tx, actor, {
            venueId: order.venueId,
            orderId: order.id,
            subjectId: line.id,
            kind: "line.seat",
            payload: { from: line.seat, to: input.seat }
        });
    });
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
}

/**
 * What the guests of a check cannot eat, as the whole list (a retry lands the
 * same). The kitchen screen and the next station paper show it.
 */
export async function setAllergies(input: AllergiesInput, actor: Actor): Promise<void> {
    const order = await liveOrder(input.orderId, actor);
    const before = await prisma.hospitalityOrder.findUniqueOrThrow({
        where: { id: order.id },
        select: { allergies: true }
    });
    const from = allergenList(before.allergies);
    if (from.join(",") === input.allergies.join(",")) return;
    await prisma.$transaction(async (tx) => {
        await touchOrder(tx, order.id, actor);
        await tx.hospitalityOrder.update({
            where: { id: order.id },
            data: { allergies: input.allergies }
        });
        await audit(tx, actor, {
            venueId: order.venueId,
            orderId: order.id,
            subjectId: order.id,
            kind: "order.allergies",
            payload: { from, to: input.allergies }
        });
    });
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "kitchen" });
}

/**
 * A note on the whole check ("all the mains at once", "birthday at table 4")
 * and the station it is for. The next ticket fired to that station prints it,
 * and its kitchen screen shows it; an empty note clears it.
 */
export async function setOrderNote(input: OrderNoteInput, actor: Actor): Promise<void> {
    const order = await liveOrder(input.orderId, actor);
    const before = await prisma.hospitalityOrder.findUniqueOrThrow({
        where: { id: order.id },
        select: { note: true, noteTarget: true }
    });
    const target = input.note ? input.target : "all";
    if (before.note === input.note && readNoteTarget(before.noteTarget) === target) return;
    // Once a ticket went out the note is on paper as it was: changing it here would leave the screens and the tickets disagreeing.
    const sent = await prisma.hospitalityOrderLine.count({
        where: { orderId: order.id, sentAt: { not: null } }
    });
    if (sent > 0) throw new HospitalityRefusal("orders.noteSent");
    await prisma.$transaction(async (tx) => {
        await touchOrder(tx, order.id, actor);
        await tx.hospitalityOrder.update({
            where: { id: order.id },
            data: { note: input.note, noteTarget: target }
        });
        await audit(tx, actor, {
            venueId: order.venueId,
            orderId: order.id,
            subjectId: order.id,
            kind: "order.note",
            payload: { from: before.note, to: input.note, target }
        });
    });
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "kitchen" });
}

/** Fires what is still pending and answers how many lines went. */
export async function sendLines(
    orderId: string,
    course: number | null,
    actor: Actor
): Promise<number> {
    return (await fireLines(orderId, course, actor)).length;
}

const UNDO_WINDOW_MS = 10 * 60_000;

/**
 * A pending line is simply removed; a sent one is voided so the kitchen sees
 * it. What the line was is kept in the audit event, which is what an undo
 * puts back - never a copy sent by the device.
 */
export async function removeLine(
    lineId: string,
    actor: Actor,
    seen?: number,
    reason = "",
    approve?: Approve
): Promise<VoidedLines | null> {
    const line = await prisma.hospitalityOrderLine.findUnique({ where: { id: lineId } });
    if (!line || line.status === "void") return null;
    // A dish of a set menu comes off with its set menu, never alone: the set price would stay for less.
    // A buffet round's dish carries no money, so it comes off on its own.
    if (line.setOf && !line.remakeOf && line.round === 0)
        throw new HospitalityRefusal("setMenu.refused.partOf", { name: line.setName });
    // A set menu takes its dishes with it, a dish the lines of its options made elsewhere.
    const dishes =
        line.status === SET_STATUS || hasStationOption(line.modifiers)
            ? await prisma.hospitalityOrderLine.findMany({
                  where: { orderId: line.orderId, setOf: line.id, status: { not: "void" } }
              })
            : [];
    // The kitchen already has it: the record says why it came off, and a
    // manager signs it - else sent items could be taken off one by one and
    // the table closed for less than was served.
    const fired =
        line.status === SET_STATUS
            ? line.sentAt !== null || dishes.some((d) => d.status !== "pending")
            : line.status !== "pending";
    if (fired && !reason.trim()) throw new HospitalityRefusal("orders.lineReason");
    const order = await liveOrder(line.orderId, actor);
    if (fired && !approve) throw new HospitalityRefusal("approval.needed");
    const approvedBy = fired && approve ? await approve(order.venueId) : null;
    const stored = (l: typeof line) => ({
        ...l,
        createdAt: l.createdAt.toISOString(),
        sentAt: l.sentAt?.toISOString() ?? null,
        readyAt: l.readyAt?.toISOString() ?? null,
        servedAt: l.servedAt?.toISOString() ?? null,
        stockAt: l.stockAt?.toISOString() ?? null
    });
    // Each removal its own paper: removed, undone and removed again tells the kitchen twice.
    const voided = fired
        ? {
              orderId: order.id,
              reason: reason.trim(),
              key: `line:${lineId}:${randomUUID()}`,
              lines: [line, ...dishes]
                  .filter((l) => l.status !== "pending" && l.status !== SET_STATUS)
                  .map(voidedLine)
          }
        : null;
    const language = await ticketLanguage();
    const removed = await prisma.$transaction(async (tx) => {
        await touchOrder(tx, order.id, actor, seen);
        // Read again under the lock: a line another till fired or removed a moment ago.
        const held = await tx.hospitalityOrderLine.findMany({
            where: { id: { in: [lineId, ...dishes.map((d) => d.id)] } },
            select: { id: true, status: true }
        });
        const current = held.find((l) => l.id === lineId);
        if (!current || current.status === "void") return false;
        if (!fired && held.some((l) => l.status !== "pending" && l.status !== SET_STATUS))
            throw new HospitalityRefusal("orders.changed");
        if (!fired) {
            if (dishes.length > 0)
                await tx.hospitalityOrderLine.deleteMany({
                    where: { orderId: order.id, setOf: lineId, status: "pending" }
                });
            await tx.hospitalityOrderLine.delete({ where: { id: lineId } });
        } else {
            await tx.hospitalityOrderLine.update({
                where: { id: lineId },
                data: { status: "void" }
            });
            if (dishes.length > 0)
                await tx.hospitalityOrderLine.updateMany({
                    where: { orderId: order.id, setOf: lineId, status: { not: "void" } },
                    data: { status: "void" }
                });
        }
        await repriceOrder(tx, order.id);
        await assertPaidCovered(tx, order.id);
        // The stations' VOID paper is owed from here: written with the removal, so it outlives a crash.
        if (voided) await oweVoid(tx, order.venueId, voided, actor, language);
        await audit(tx, actor, {
            venueId: order.venueId,
            orderId: order.id,
            subjectId: lineId,
            kind: "line.remove",
            payload: {
                reason: reason.trim(),
                approvedBy: approvedBy
                    ? { id: approvedBy.id, name: approvedBy.name, via: approvedBy.via }
                    : null,
                line: stored(line),
                ...(dishes.length > 0 ? { set: dishes.map(stored) } : {})
            }
        });
        return true;
    });
    if (removed === false) return null;
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
    if (fired && dishes.some((d) => d.status === "sent"))
        publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "kitchen" });
    // Written down above; the caller prints it now (lib/print-outbox printNow).
    return voided;
}

/** Writes the VOID paper of what a station had into the outbox. */
async function oweVoid(
    tx: Prisma.TransactionClient,
    venueId: string,
    voided: VoidedLines,
    actor: Actor,
    language: string
): Promise<void> {
    const lines = voided.lines.filter((l) => l.station !== DIRECT);
    await enqueuePrint(tx, {
        venueId,
        orderId: voided.orderId,
        lineIds: lines.map((l) => l.id),
        actor,
        language,
        voided: { key: voided.key, reason: voided.reason, lines }
    });
}

/** Lines a station already had, taken off: what its VOID paper lists. */
export interface VoidedLines {
    readonly orderId: string;
    readonly reason: string;
    /** Unique per removal, so a retried one prints no second paper. */
    readonly key: string;
    readonly lines: PrintLine[];
}

function voidedLine(l: Prisma.HospitalityOrderLineGetPayload<object>): PrintLine {
    return {
        id: l.id,
        name: l.name,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        taxRateBp: l.taxRateBp,
        modifiers: readModifiers(l.modifiers),
        discount: readDiscount(l.discount),
        note: l.note,
        course: l.course,
        station: l.station,
        status: l.status,
        seat: l.seat
    };
}

const removedLine = z
    .object({
        id: z.string(),
        orderId: z.string(),
        productId: z.string().nullable(),
        name: z.string(),
        unitPrice: z.number().int(),
        taxRateBp: z.number().int(),
        quantity: z.number().int(),
        modifiers: z.unknown(),
        note: z.string(),
        course: z.number().int(),
        station: z.string(),
        // Absent on a removal recorded before seats and remakes.
        seat: z.number().int().optional(),
        remakeOf: z.string().nullable().optional(),
        // Absent on a removal recorded before area surcharges.
        surcharge: z.number().int().optional(),
        // Absent on a removal recorded before set menus.
        setOf: z.string().nullable().optional(),
        setName: z.string().optional(),
        status: z.string(),
        discount: z.unknown(),
        byName: z.string(),
        // What the line was charged and when it was taken; absent on a removal recorded before these.
        promoOff: z.number().int().optional(),
        promoName: z.string().optional(),
        held: z.boolean().optional(),
        round: z.number().int().optional(),
        createdAt: z.coerce.date().optional()
    })
    .passthrough();

const removedLineSchema = z.object({ line: removedLine, set: z.array(removedLine).optional() });

/**
 * Undo of a removal: the line comes back as it was, from the audit trail, once.
 * Answers the lines a station had, whose order the caller prints again: the
 * kitchen was told they were off.
 */
export async function restoreLine(lineId: string, actor: Actor): Promise<{ orderId: string; fired: string[] } | null> {
    const event = await prisma.hospitalityAuditEvent.findFirst({
        where: {
            subjectId: lineId,
            kind: "line.remove",
            at: { gte: new Date(Date.now() - UNDO_WINDOW_MS) }
        },
        orderBy: { at: "desc" }
    });
    const parsed = removedLineSchema.safeParse(event?.payload);
    if (!event || !parsed.success) throw new HospitalityRefusal("orders.undoExpired");
    const was = parsed.data.line;
    const order = await liveOrder(was.orderId, actor);
    // What the station had goes to it again; what was still pending waits for its send.
    const back = [was, ...(parsed.data.set ?? [])].filter((l) => l.status !== "pending" && l.status !== SET_STATUS);
    const fired = back.map((l) => l.id);
    const language = await ticketLanguage();
    const restored = await prisma.$transaction(async (tx) => {
        await touchOrder(tx, order.id, actor);
        const now = await tx.hospitalityOrderLine.findUnique({
            where: { id: lineId },
            select: { status: true }
        });
        if (now && now.status !== "void") return false;
        // A set menu comes back with the dishes it took off with it.
        for (const line of [was, ...(parsed.data.set ?? [])]) await putBack(tx, line);
        await repriceOrder(tx, order.id);
        await enqueuePrint(tx, {
            venueId: order.venueId,
            orderId: order.id,
            lineIds: back.filter((l) => l.station !== DIRECT).map((l) => l.id),
            actor,
            language
        });
        await audit(tx, actor, {
            venueId: order.venueId,
            orderId: order.id,
            subjectId: lineId,
            kind: "line.restore",
            payload: { status: was.status }
        });
        return true;
    });
    if (!restored) return null;
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
    if (fired.length === 0) return null;
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "kitchen" });
    return { orderId: order.id, fired };
}

/** One removed line as it was: its status back when it was voided, the row again when it was deleted. */
async function putBack(
    tx: Prisma.TransactionClient,
    was: z.infer<typeof removedLine>
): Promise<void> {
    const now = await tx.hospitalityOrderLine.findUnique({
        where: { id: was.id },
        select: { status: true }
    });
    if (now) {
        if (now.status === "void")
            await tx.hospitalityOrderLine.update({
                where: { id: was.id },
                data: { status: was.status }
            });
        return;
    }
    await tx.hospitalityOrderLine.create({
        data: {
            id: was.id,
            orderId: was.orderId,
            productId: was.productId,
            name: was.name,
            unitPrice: was.unitPrice,
            taxRateBp: was.taxRateBp,
            quantity: was.quantity,
            modifiers: (was.modifiers ?? []) as Prisma.InputJsonValue,
            note: was.note,
            course: was.course,
            seat: was.seat ?? 0,
            remakeOf: was.remakeOf ?? null,
            setOf: was.setOf ?? null,
            setName: was.setName ?? "",
            station: was.station,
            status: was.status,
            discount:
                was.discount == null ? Prisma.DbNull : (was.discount as Prisma.InputJsonValue),
            byName: was.byName,
            surcharge: was.surcharge ?? 0,
            promoOff: was.promoOff ?? 0,
            promoName: was.promoName ?? "",
            held: was.held ?? false,
            round: was.round ?? 0,
            ...(was.createdAt ? { createdAt: was.createdAt } : {})
        }
    });
}

export interface StaffView {
    readonly id: string;
    readonly name: string;
    readonly role: string;
}

/** The venue's front-of-house people a table can be handed to (the kitchen does not take tables). */
export async function readServingStaff(venueId: string): Promise<StaffView[]> {
    return prisma.hospitalityStaff.findMany({
        where: { ...worksAt(venueId), active: true, role: { not: "kitchen" } },
        orderBy: { name: "asc" },
        select: { id: true, name: true, role: true },
        take: 200
    });
}

/**
 * Hands checks to another waiter: one table, or all a waiter leaves behind.
 * The new name comes from the server (the person on this screen, a staff
 * profile of this venue, or someone already serving an open check here), each
 * check is raised a version so a device that showed the old waiter refreshes,
 * and every check moved is audited with who had it. Checks already closed are
 * skipped; doing it twice changes nothing.
 */
export async function reassignOrders(input: HandoverInput, actor: Actor): Promise<number> {
    ownVenue(actor, input.venueId);
    const to = await handoverPerson(input, actor);
    const moved = await prisma.$transaction(async (tx) => {
        const orders = await tx.hospitalityOrder.findMany({
            where: {
                id: { in: [...input.orderIds] },
                venueId: input.venueId,
                status: { in: LIVE }
            },
            select: { id: true, waiterId: true, staffId: true, waiterName: true },
            orderBy: { id: "asc" }
        });
        let count = 0;
        for (const order of orders) {
            if (
                order.waiterId === to.waiterId &&
                order.staffId === to.staffId &&
                order.waiterName === to.name
            )
                continue;
            await touchOrder(tx, order.id, actor);
            await tx.hospitalityOrder.update({
                where: { id: order.id },
                data: { waiterId: to.waiterId, staffId: to.staffId, waiterName: to.name }
            });
            await audit(tx, actor, {
                venueId: input.venueId,
                orderId: order.id,
                kind: "order.handover",
                payload: {
                    from: {
                        waiterId: order.waiterId,
                        staffId: order.staffId,
                        name: order.waiterName
                    },
                    to
                }
            });
            count += 1;
        }
        return count;
    });
    if (moved > 0)
        publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "orders" });
    return moved;
}

async function handoverPerson(
    input: HandoverInput,
    actor: Actor
): Promise<{ waiterId: string | null; staffId: string | null; name: string }> {
    if (input.to.kind === "me")
        return {
            waiterId: actor.device ? null : actor.id,
            staffId: actor.staffId ?? null,
            name: actor.name
        };
    if (input.to.kind === "staff") {
        const person = await prisma.hospitalityStaff.findFirst({
            where: {
                id: input.to.id,
                ...worksAt(input.venueId),
                active: true,
                role: { not: "kitchen" }
            },
            select: { id: true, name: true }
        });
        if (!person) throw new HospitalityRefusal("handover.gone");
        return { waiterId: null, staffId: person.id, name: person.name };
    }
    // Someone serving here now: the name they have on their open checks.
    const theirs = await prisma.hospitalityOrder.findFirst({
        where: { venueId: input.venueId, waiterId: input.to.id, status: { in: LIVE } },
        orderBy: { openedAt: "desc" },
        select: { waiterName: true }
    });
    if (!theirs) throw new HospitalityRefusal("handover.gone");
    return { waiterId: input.to.id, staffId: null, name: theirs.waiterName };
}

/** Moves an order to another free table, or merges it into the order already there. */
/**
 * What moving a check to `tableId` does to its prices: nothing when both
 * tables are in the same area; otherwise the lines not yet sent take the new
 * area's price and surcharge, and the ones already sent keep theirs.
 */
export async function previewMove(
    orderId: string,
    tableId: string,
    actor: Actor
): Promise<MovePreview> {
    const order = await liveOrder(orderId, actor);
    const table = await prisma.hospitalityTable.findFirst({
        where: { id: tableId, room: { venueId: order.venueId } },
        select: { id: true }
    });
    if (!table) throw new HospitalityRefusal("orders.tableGone");
    return movePrices(order, tableId);
}

async function movePrices(
    order: { id: string; venueId: string; tableId: string | null },
    tableId: string
): Promise<MovePreview> {
    const [from, to] = await Promise.all([
        areaOfTable(prisma, order.tableId),
        areaOfTable(prisma, tableId)
    ]);
    if ((from?.id ?? null) === (to?.id ?? null)) return { changes: [], difference: 0, keptSent: 0 };
    const lines = await prisma.hospitalityOrderLine.findMany({
        where: { orderId: order.id },
        select: {
            id: true,
            productId: true,
            name: true,
            unitPrice: true,
            quantity: true,
            modifiers: true,
            discount: true,
            status: true,
            sentAt: true,
            surcharge: true,
            remakeOf: true,
            setOf: true
        },
        take: 1000
    });
    return previewReprice(prisma, order.venueId, lines, to);
}

/**
 * Moves a check to another table, onto the check already there if any. When
 * the new table is in an area with other prices, the unsent lines are
 * repriced, and only with `confirmed` (the screen showed the difference
 * first); a move that would change prices without it is refused.
 */
export async function moveOrder(
    orderId: string,
    tableId: string,
    actor: Actor,
    seen?: number,
    confirmed = false
): Promise<string> {
    const order = await liveOrder(orderId, actor);
    // A delivery stays a delivery: its customer and its fee would be lost at a table.
    if (order.channel === "delivery") throw new HospitalityRefusal("delivery.atTable");
    const table = await prisma.hospitalityTable.findFirst({
        where: { id: tableId, room: { venueId: order.venueId } },
        select: { id: true, room: { select: { areaId: true } } }
    });
    if (!table) throw new HospitalityRefusal("orders.tableGone");
    const prices = await movePrices(order, tableId);
    if (prices.changes.length > 0 && !confirmed)
        throw new HospitalityRefusal("orders.pricesChange");
    const target = await prisma.hospitalityOrder.findFirst({
        where: { tableId, status: { in: LIVE }, id: { not: orderId } },
        select: { id: true, taxIncluded: true, allergies: true }
    });
    // Tax in the price and tax on top cannot share a check: the total would change.
    if (target && target.taxIncluded !== order.taxIncluded)
        throw new HospitalityRefusal("orders.changed");
    // A payment taken before the till was closed stays with the shift that counted it
    // (a closed Z never changes), so a part-paid order cannot be merged into another.
    // Moving only the unpaid items is the way forward, and the sentence says so.
    if (target && (await paidInClosedShift(orderId)))
        throw new HospitalityRefusal("orders.paidBeforeClose");
    const language = await ticketLanguage();
    await prisma.$transaction(async (tx) => {
        await touchOrder(tx, orderId, actor, seen);
        // The stations cooking for this check are told where it went; read before its lines leave.
        if (order.tableId !== tableId) {
            const told = await cooking(tx, order.venueId, await tx.hospitalityOrderLine.findMany({ where: { orderId } }));
            if (told.length > 0)
                await enqueuePrint(tx, {
                    venueId: order.venueId,
                    orderId: target?.id ?? orderId,
                    lineIds: told.map((l) => l.id),
                    actor,
                    language,
                    notice: {
                        from: await placeName(tx, orderId),
                        to: await tableName(tx, tableId),
                        lines: told.map((l) => ({ station: l.station, name: l.name, quantity: l.quantity }))
                    }
                });
        }
        if (target) {
            await touchOrder(tx, target.id, actor);
            // What the joining check was given goes with it, before its lines do.
            const given = await tx.hospitalityOrder.findUniqueOrThrow({
                where: { id: orderId },
                include: { lines: true }
            });
            await carryOver(
                tx,
                {
                    discount: readDiscount(given.discount),
                    subtotal: subtotalOf(given.lines),
                    customerId: given.customerId,
                    rewardKind: given.rewardKind ?? "",
                    rewardUnits: given.rewardUnits,
                    rewardLineId: given.rewardLineId,
                    voucherId: given.voucherId,
                    promoCode: given.promoCode ?? "",
                    promoIds: given.promoIds ?? [],
                    note: given.note ?? ""
                },
                target.id
            );
            if (given.voucherId) {
                await tx.hospitalityGiftCardHold.deleteMany({ where: { orderId: target.id, cardId: given.voucherId } });
                await tx.hospitalityGiftCardHold.updateMany({
                    where: { orderId, cardId: given.voucherId },
                    data: { orderId: target.id }
                });
            }
            await tx.hospitalityOrderLine.updateMany({
                where: { orderId },
                data: { orderId: target.id }
            });
            await tx.hospitalityPayment.updateMany({
                where: { orderId },
                data: { orderId: target.id }
            });
            // What the guests who join cannot eat stays on the check they join.
            const source = await tx.hospitalityOrder.findUnique({
                where: { id: orderId },
                select: { allergies: true }
            });
            if (source?.allergies?.length)
                await tx.hospitalityOrder.update({
                    where: { id: target.id },
                    data: {
                        allergies: allergenList([...(target.allergies ?? []), ...source.allergies])
                    }
                });
            await tx.hospitalityOrder.update({
                where: { id: orderId },
                data: { status: "void", closedAt: new Date(), voucherId: null, rewardKind: "", rewardUnits: 0, rewardLineId: null }
            });
        } else {
            await tx.hospitalityOrder.update({
                where: { id: orderId },
                data: { tableId, areaId: table.room?.areaId ?? null }
            });
        }
        await applyReprice(tx, prices);
        await repriceOrder(tx, target?.id ?? orderId);
        await assertPaidCovered(tx, target?.id ?? orderId);
        await audit(tx, actor, {
            venueId: order.venueId,
            orderId,
            kind: "order.move",
            payload: {
                tableId,
                mergedInto: target?.id ?? null,
                repriced: prices.changes.map((c) => ({
                    lineId: c.lineId,
                    before: c.before,
                    after: c.after
                }))
            }
        });
    });
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
    return target?.id ?? orderId;
}

/** The lines a station has been given and is still on: what a move must tell it about. */
async function cooking<T extends { station: string; status: string; sentAt: Date | null }>(
    tx: Prisma.TransactionClient,
    venueId: string,
    lines: readonly T[]
): Promise<T[]> {
    const given = lines.filter((l) => l.station !== DIRECT && l.sentAt != null);
    if (given.length === 0) return given;
    const modeOf = await prepModesFor(tx, venueId);
    return given.filter(
        (l) =>
            (l.status === "sent" ||
                l.status === "ready" ||
                // At a station that only prints, "served" is all a ticket ever gets.
                (l.status === "served" && modeOf(l.station) === "print"))
    );
}

async function tableName(tx: Prisma.TransactionClient, tableId: string): Promise<string> {
    const table = await tx.hospitalityTable.findUnique({ where: { id: tableId }, select: { name: true } });
    return table?.name ?? "";
}

/** Where a check is as its ticket named it: the table, else its label or number. */
async function placeName(tx: Prisma.TransactionClient, orderId: string): Promise<string> {
    const order = await tx.hospitalityOrder.findUnique({
        where: { id: orderId },
        select: { tableId: true, label: true, pickupNo: true }
    });
    if (order?.tableId) return tableName(tx, order.tableId);
    return order?.label || (order?.pickupNo ? `#${order.pickupNo}` : "");
}

/**
 * Splits a table: the chosen quantities of the chosen lines go to another
 * table - onto the order already there, or a new one with the id the device
 * made. Part of a line (two of three beers) leaves as a new line with the id
 * the device made, so a replay finds it stored and moves nothing twice.
 */
export async function splitOrder(input: SplitInput, actor: Actor): Promise<string> {
    const order = await liveOrder(input.orderId, actor);
    if (order.channel === "delivery") throw new HospitalityRefusal("delivery.atTable");
    const table = await prisma.hospitalityTable.findFirst({
        where: { id: input.tableId, room: { venueId: order.venueId } },
        select: { id: true, room: { select: { areaId: true } } }
    });
    if (!table) throw new HospitalityRefusal("orders.tableGone");
    const already = await prisma.hospitalityOrderLine.findMany({
        where: { id: { in: input.lines.map((l) => l.newLineId) } },
        select: { orderId: true }
    });
    if (already[0]) return already[0].orderId;
    const existing = await prisma.hospitalityOrder.findFirst({
        where: { tableId: input.tableId, status: { in: LIVE }, id: { not: order.id } },
        select: { id: true }
    });
    const targetId = existing?.id ?? input.targetOrderId;
    const language = await ticketLanguage();
    await prisma.$transaction(async (tx) => {
        await touchOrder(tx, order.id, actor, input.version);
        // Read under the lock, so the quantities split are the ones stored now.
        const lines = await tx.hospitalityOrderLine.findMany({
            where: {
                orderId: order.id,
                id: { in: input.lines.map((l) => l.lineId) },
                status: { not: "void" }
            }
        });
        const byId = new Map(lines.map((l) => [l.id, l]));
        // An item paid for stays on the check holding its payment, or it would be charged twice.
        const paid = await tx.hospitalityPayment.findMany({
            where: { orderId: order.id, ...STANDING },
            select: { lineIds: true }
        });
        const paidLines = new Set(paid.flatMap((p) => p.lineIds));
        if (input.lines.some((l) => paidLines.has(l.lineId)))
            throw new HospitalityRefusal("orders.paidLine");
        // A reward stays with its check: its free item moved away would cost no stamps,
        // and points taken off a check left too small would be spent for nothing.
        const rewarded = await tx.hospitalityOrder.findUniqueOrThrow({
            where: { id: order.id },
            include: { lines: true }
        });
        if (rewarded.rewardKind === "stamps" && input.lines.some((l) => l.lineId === rewarded.rewardLineId))
            throw new HospitalityRefusal("orders.splitReward");
        if (rewarded.rewardKind === "points") {
            const moving = new Map(input.lines.map((l) => [l.lineId, l.quantity]));
            const stays = rewarded.lines.map((l) => ({ ...l, quantity: l.quantity - Math.min(l.quantity, moving.get(l.id) ?? 0) }));
            if (subtotalOf(stays) < (readDiscount(rewarded.discount)?.value ?? 0))
                throw new HospitalityRefusal("orders.splitReward");
        }
        if (existing) {
            await touchOrder(tx, existing.id, actor);
        } else {
            const source = await tx.hospitalityOrder.findUnique({
                where: { id: order.id },
                select: { allergies: true, discount: true, rewardKind: true }
            });
            // A percentage off the check is off both halves; an amount stays where it was given.
            const share = source?.rewardKind ? null : readDiscount(source?.discount);
            await tx.hospitalityOrder.create({
                data: {
                    id: targetId,
                    allergies: source?.allergies ?? [],
                    areaId: table.room?.areaId ?? null,
                    ...(share?.kind === "percent" ? { discount: { ...share } } : {}),
                    venueId: order.venueId,
                    tableId: input.tableId,
                    waiterId: actor.device ? null : actor.id,
                    staffId: actor.staffId ?? null,
                    waiterName: actor.name,
                    updatedByName: actor.name,
                    taxIncluded: order.taxIncluded,
                    serviceBp: input.tableId ? order.serviceBp : 0
                }
            });
        }
        // Allergies also join a check already at the other table.
        if (existing) {
            const [from, to] = await Promise.all(
                [order.id, existing.id].map((id) =>
                    tx.hospitalityOrder.findUnique({ where: { id }, select: { allergies: true } })
                )
            );
            if (from?.allergies?.length)
                await tx.hospitalityOrder.update({
                    where: { id: existing.id },
                    data: { allergies: allergenList([...(to?.allergies ?? []), ...from.allergies]) }
                });
        }
        // What moves and a station already has is told to it, in the quantities that leave.
        if (order.tableId !== input.tableId) {
            const leaving = new Map(input.lines.map((l) => [l.lineId, l]));
            const all = await tx.hospitalityOrderLine.findMany({ where: { orderId: order.id } });
            const moving = all.flatMap((l) => {
                const own = leaving.get(l.id);
                if (own && !(l.setOf && !l.remakeOf))
                    return [{ ...l, id: own.quantity < l.quantity ? own.newLineId : l.id, quantity: Math.min(own.quantity, l.quantity) }];
                const dish = l.setOf ? leaving.get(l.setOf) : undefined;
                const head = dish ? all.find((x) => x.id === l.setOf) : undefined;
                if (!dish || !head) return [];
                return [{ ...l, quantity: leavingShare(l.quantity, dish.quantity, head.quantity) }];
            });
            const told = await cooking(tx, order.venueId, moving);
            if (told.length > 0)
                await enqueuePrint(tx, {
                    venueId: order.venueId,
                    orderId: targetId,
                    lineIds: told.map((l) => l.id),
                    actor,
                    language,
                    notice: {
                        from: await placeName(tx, order.id),
                        to: await tableName(tx, input.tableId),
                        lines: told.map((l) => ({ station: l.station, name: l.name, quantity: l.quantity }))
                    }
                });
        }
        for (const move of input.lines) {
            const line = byId.get(move.lineId);
            if (!line) throw new HospitalityRefusal("orders.changed");
            // A set menu's dishes go where the set menu goes, never on their own.
            if (line.setOf && !line.remakeOf) continue;
            const quantity = Math.min(move.quantity, line.quantity);
            if (quantity === line.quantity) {
                await tx.hospitalityOrderLine.update({
                    where: { id: line.id },
                    data: { orderId: targetId }
                });
                // A set menu's dishes, and the lines of options made elsewhere, go with their dish.
                await tx.hospitalityOrderLine.updateMany({
                    where: { orderId: order.id, setOf: line.id },
                    data: { orderId: targetId }
                });
                continue;
            }
            // Part of a set menu's line would leave its dishes behind: set menus move whole.
            if (line.status === SET_STATUS)
                throw new HospitalityRefusal("setMenu.refused.splitWhole", { name: line.name });
            const { id: _id, orderId: _orderId, ...rest } = line;
            // The surcharge goes with the units, to the cent.
            const [stays = 0, goes = 0] = allocate(line.surcharge, [
                line.quantity - quantity,
                quantity
            ]);
            // Money off in cents is shared like the surcharge, never copied to both parts.
            const parts = [line.quantity - quantity, quantity];
            const [promoStays = 0, promoGoes = 0] = allocate(line.promoOff ?? 0, parts);
            const off = readDiscount(line.discount);
            const offs = off?.kind === "amount" ? allocate(off.value, parts) : null;
            const discountFor = (part: number) =>
                line.discount === null
                    ? Prisma.DbNull
                    : ((offs
                          ? { ...off, value: offs[part] ?? 0 }
                          : line.discount) as Prisma.InputJsonValue);
            await tx.hospitalityOrderLine.update({
                where: { id: line.id },
                data: {
                    quantity: line.quantity - quantity,
                    surcharge: stays,
                    promoOff: promoStays,
                    ...(offs ? { discount: discountFor(0) } : {})
                }
            });
            await tx.hospitalityOrderLine.create({
                data: {
                    ...rest,
                    id: move.newLineId,
                    orderId: targetId,
                    quantity,
                    surcharge: goes,
                    promoOff: promoGoes,
                    modifiers: (line.modifiers ?? []) as Prisma.InputJsonValue,
                    discount: discountFor(1)
                }
            });
            const parted = [{ from: line.id, to: move.newLineId }];
            if (hasStationOption(line.modifiers))
                parted.push(...(await splitOptionLines(tx, line, quantity, move.newLineId, targetId)));
            await oweMovedUnits(tx, order.id, parted);
        }
        await audit(tx, actor, {
            venueId: order.venueId,
            orderId: order.id,
            kind: "order.split",
            payload: { targetOrderId: targetId, tableId: input.tableId, lines: input.lines }
        });
        await repriceOrder(tx, order.id);
        await repriceOrder(tx, targetId);
        await assertPaidCovered(tx, order.id);
    });
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
    return targetId;
}

/** How many of an option's line leave with `moving` of a dish's `of` units. */
function leavingShare(quantity: number, moving: number, of: number): number {
    return Math.round((quantity * Math.min(moving, of)) / of);
}

/** Part of a dish leaves: the lines of its options made elsewhere leave in the same proportion. */
async function splitOptionLines(
    tx: Prisma.TransactionClient,
    dish: Prisma.HospitalityOrderLineGetPayload<object>,
    moving: number,
    newDishId: string,
    targetId: string
): Promise<Array<{ from: string; to: string }>> {
    const made: Array<{ from: string; to: string }> = [];
    const children = await tx.hospitalityOrderLine.findMany({
        where: { orderId: dish.orderId, setOf: dish.id }
    });
    const optionIds = readModifiers(dish.modifiers).flatMap((m) => (m.id ? [m.id] : []));
    for (const child of children) {
        // Part of the dish stays, so at least one of each of its options stays with it.
        const share = leavingShare(child.quantity, moving, dish.quantity);
        const goes = Math.min(share, child.quantity - 1);
        if (goes <= 0) continue;
        const option = optionIds.find((id) => childId(dish.id, id) === child.id);
        await tx.hospitalityOrderLine.update({
            where: { id: child.id },
            data: { quantity: child.quantity - goes }
        });
        const { id: _id, orderId: _orderId, ...rest } = child;
        const id = option ? childId(newDishId, option) : randomUUID();
        made.push({ from: child.id, to: id });
        await tx.hospitalityOrderLine.create({
            data: {
                ...rest,
                id,
                orderId: targetId,
                setOf: newDishId,
                quantity: goes,
                modifiers: (child.modifiers ?? []) as Prisma.InputJsonValue,
                discount:
                    child.discount === null
                        ? Prisma.DbNull
                        : (child.discount as Prisma.InputJsonValue)
            }
        });
    }
    return made;
}

/** A station ticket still owed for a line also owes the units split off it, or they are never cooked. */
async function oweMovedUnits(
    tx: Prisma.TransactionClient,
    orderId: string,
    parted: ReadonlyArray<{ from: string; to: string }>
): Promise<void> {
    const jobs = await tx.hospitalityPrintJob.findMany({
        where: { orderId, kind: "kitchen", state: { in: ["pending", "printing", "failed"] } },
        select: { id: true, lineIds: true },
        take: 100
    });
    for (const job of jobs) {
        const more = parted.filter((p) => job.lineIds.includes(p.from)).map((p) => p.to);
        if (more.length > 0)
            await tx.hospitalityPrintJob.update({
                where: { id: job.id },
                data: { lineIds: [...job.lineIds, ...more] }
            });
    }
}

/** Saves a room's plan: tables kept are moved, new ones made, missing ones removed. */
export async function saveFloor(input: FloorInput, actorId: string): Promise<string> {
    const room = input.roomId
        ? await prisma.hospitalityRoom.update({
              where: { id: input.roomId, venueId: input.venueId },
              data: { name: input.name },
              select: { id: true, venueId: true }
          })
        : await prisma.hospitalityRoom.create({
              data: { venueId: input.venueId, name: input.name, position: Date.now() },
              select: { id: true, venueId: true }
          });
    const keep = input.tables.flatMap((t) => (t.id ? [t.id] : []));
    const leaving = await prisma.hospitalityTable.findMany({
        where: { roomId: room.id, id: { notIn: keep } },
        select: { id: true }
    });
    const busy = leaving.length
        ? await prisma.hospitalityOrder.count({
              where: { status: { in: LIVE }, tableId: { in: leaving.map((x) => x.id) } }
          })
        : 0;
    if (busy > 0) throw new HospitalityRefusal("orders.tableBusy");
    await prisma.$transaction([
        prisma.hospitalityTable.deleteMany({ where: { roomId: room.id, id: { notIn: keep } } }),
        ...input.tables.map(({ id, ...data }) =>
            id
                ? prisma.hospitalityTable.update({ where: { id, roomId: room.id }, data })
                : prisma.hospitalityTable.create({ data: { ...data, roomId: room.id } })
        )
    ]);
    publishHospitalityChange({ venueId: room.venueId, actorId, topic: "floor" });
    return room.id;
}

/** A table left after a paid check is clean and ready again. Marking a clean one changes nothing. */
export async function markTableClean(tableId: string, actor: Actor): Promise<void> {
    const table = await prisma.hospitalityTable.findUnique({
        where: { id: tableId },
        select: { dirtySince: true, room: { select: { venueId: true } } }
    });
    if (!table) throw new HospitalityRefusal("orders.tableGone");
    ownVenue(actor, table.room.venueId);
    if (!table.dirtySince) return;
    const venueId = table.room.venueId;
    await prisma.$transaction(async (tx) => {
        const done = await tx.hospitalityTable.updateMany({
            where: { id: tableId, dirtySince: { not: null } },
            data: { dirtySince: null }
        });
        if (done.count > 0)
            await audit(tx, actor, {
                venueId,
                subjectId: tableId,
                kind: "table.clean",
                payload: { dirtySince: table.dirtySince?.toISOString() }
            });
    });
    publishHospitalityChange({ venueId, actorId: actor.id, topic: "orders" });
}

/** Sets how many guests are at the table; every floor redraws its chairs. */
export async function setCovers(orderId: string, covers: number, actor: Actor): Promise<void> {
    const order = await prisma.hospitalityOrder.findUnique({
        where: { id: orderId },
        select: { venueId: true, status: true, covers: true }
    });
    if (!order || !LIVE.includes(order.status)) throw new HospitalityRefusal("orders.gone");
    ownVenue(actor, order.venueId);
    if (order.covers === covers) return;
    await prisma.$transaction(async (tx) => {
        await touchOrder(tx, orderId, actor);
        await tx.hospitalityOrder.update({ where: { id: orderId }, data: { covers } });
        await audit(tx, actor, {
            venueId: order.venueId,
            orderId,
            kind: "order.covers",
            payload: { from: order.covers, to: covers }
        });
    });
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
}

/**
 * Closes a check that should not be there: a table opened by mistake, guests
 * who left without ordering. Nothing sent and nothing paid: anyone closes it
 * in one tap. Something the kitchen already has: it needs a reason and a
 * manager's approval, and those lines are voided so the kitchen screen drops
 * them. A check with a payment on it is never voided here: that money is
 * refunded first. The table is free again; closing it twice changes nothing.
 */
export async function voidOrder(
    input: VoidInput,
    actor: Actor,
    approve: Approve
): Promise<VoidedLines | null> {
    const order = await prisma.hospitalityOrder.findUnique({
        where: { id: input.orderId },
        select: {
            id: true,
            venueId: true,
            status: true,
            discount: true,
            taxIncluded: true,
            serviceBp: true,
            lines: { where: { status: { not: "void" } } },
            _count: { select: { payments: { where: STANDING } } },
            channel: true
        }
    });
    if (!order) throw new HospitalityRefusal("orders.gone");
    ownVenue(actor, order.venueId);
    if (order.status === "void") return null;
    if (!LIVE.includes(order.status)) throw new HospitalityRefusal("orders.closed");
    if (order._count.payments > 0) throw new HospitalityRefusal("orders.voidPaid");
    // A set menu's own line counts once its dishes are under way; its dishes count as any line (model/void-approval).
    const fired = firedLines(order.lines).length;
    if (fired > 0 && !input.reason) throw new HospitalityRefusal("orders.voidReason");
    const approvedBy = fired > 0 ? await approve(order.venueId) : null;
    const shift = await prisma.hospitalityShift.findFirst({
        where: { venueId: order.venueId, closedAt: null },
        select: { id: true }
    });
    const voided =
        fired > 0
            ? {
                  orderId: order.id,
                  reason: input.reason ?? "",
                  key: `order:${order.id}`,
                  lines: order.lines
                      .filter((l) => l.status !== "pending" && l.status !== SET_STATUS)
                      .map(voidedLine)
              }
            : null;
    // Worked out here: an open check stores no total until it is paid.
    const total = orderTotals(
        order.lines.map((l) => ({
            ...l,
            modifiers: readModifiers(l.modifiers),
            discount: readDiscount(l.discount)
        })),
        readDiscount(order.discount),
        order.taxIncluded,
        order.serviceBp
    ).total;
    const language = await ticketLanguage();
    await prisma.$transaction(async (tx) => {
        await touchOrder(tx, order.id, actor, input.version);
        // Under the lock: a payment taken a moment ago on another till wins.
        if ((await tx.hospitalityPayment.count({ where: { orderId: order.id, ...STANDING } })) > 0)
            throw new HospitalityRefusal("orders.voidPaid");
        // A round fired on another till since it was read was never approved.
        if (fired === 0) {
            const now = await tx.hospitalityOrderLine.findMany({
                where: { orderId: order.id, status: { not: "void" } }
            });
            if (firedLines(now).length > 0) throw new HospitalityRefusal("orders.changed");
        }
        await tx.hospitalityOrderLine.updateMany({
            where: { orderId: order.id, status: { not: "void" } },
            data: { status: "void" }
        });
        await tx.hospitalityOrder.update({
            where: { id: order.id },
            data: { status: "void", closedAt: new Date(), shiftId: shift?.id ?? null }
        });
        if (order.channel === "delivery") await cancelWithOrder(tx, order.id);
        if (voided) await oweVoid(tx, order.venueId, voided, actor, language);
        await audit(tx, actor, {
            venueId: order.venueId,
            orderId: order.id,
            shiftId: shift?.id ?? null,
            kind: "order.void",
            payload: {
                reason: input.reason,
                lines: order.lines.length,
                fired,
                // What the check came to when it was closed unpaid: the voids report's amount.
                total,
                approvedBy: approvedBy
                    ? { id: approvedBy.id, name: approvedBy.name, via: approvedBy.via }
                    : null
            }
        });
    });
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
    return voided;
}
