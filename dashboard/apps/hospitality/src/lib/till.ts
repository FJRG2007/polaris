/**
 * The kitchen display, discounts, payments and the till. Every function is
 * called by an action that has already checked the permission and validated
 * its input.
 *
 * A payment's id is made by the device, so paying twice from a retry stores
 * one payment. An order is closed when what was paid reaches its total, which
 * is computed here, never sent by the device. A closed order gets the next
 * simplified invoice number of its venue and year from a counter row that is
 * incremented inside the same transaction, so the series has no gaps and no
 * repeats however many tills close at once.
 *
 * Server-only.
 */

import { missingForReceipt } from "../model/business-data";
import { hospitalityT } from "./i18n";
import { stationLabels } from "../model/modifiers";
import { worksAt } from "../model/staff-venues";
import { leaveTable } from "./rooms";
import { chargeable } from "./accounts";
import { settleLoyalty } from "./loyalty";
import { Prisma } from "@polaris/db";
import { prisma, inVenueCatalog } from "./catalog-owner";
import { readDiscount, readModifiers } from "./orders";
import { seriesYear } from "../model/invoices";
import { allergenClash, allergenList, type Allergen } from "../model/allergens";
import type { Approver, ApproveDiscount } from "./approval";
import { discountShare, readLimits } from "../model/discount-limits";
import { HospitalityRefusal } from "./outcome";
import {
    audit,
    nextNumber,
    ownVenue,
    STANDING,
    touchOrder,
    type Actor,
    holdShift,
    LIVE
} from "./audit";
import { assertPaidCovered } from "./paid-guard";
import * as events from "./events";
import { tellZClosed } from "./manager-alerts";
import { publishHospitalityChange } from "./live";
import { callWhenReady } from "./pickup";
import { briefsOf, kitchenMoves, type DeliveryBrief } from "./delivery";
import { channelOf, type Channel } from "../model/availability";
import { tellGuestsReady } from "./pickup-push";
import { repriceOrder } from "./pricing";
import { shiftGiftSales, spendGiftCard, spendVoucher } from "./gift-cards";
import { takeStock } from "./stock";
import { loadStations, passStepOf } from "./stations";
import { SET_STATUS } from "../model/set-menus";
import { assembledToServe, assemblyOf } from "../model/assembly";
import { startedAt } from "../model/fire-by-prep";
import { stationKindOf } from "../model/stations";
import { RECENT_LINES, recentBumps, recentSince, type RecentTicket } from "../model/recent-bumps";
import { noteFor, readNoteTarget } from "../model/check-note";
import {
    cashSettlement,
    discountOf,
    lineGross,
    lineTotal,
    orderTotals,
    type Discount
} from "../model/pricing";
import {
    kicksDrawerNow,
    methodCounts,
    methodTakings,
    readCounts,
    shiftReport,
    type ShiftReport,
    type TipSplit
} from "../model/cash";
import { shiftVoids } from "./voids";
import { readTipPool, type PoolMember, type TipPool } from "../model/tip-pool";
import { givesChange, readTenders, tenderOf } from "../model/tenders";
import { tenderRules, venueTenders } from "./tenders";
import { kickDrawer, printShift, printX, quietly, type PrintOutcome } from "./printing";
import type { CashMoveInput, DiscountInput, NoSaleInput, PayInput } from "../model/till-schemas";

export interface KitchenTicket {
    readonly orderId: string;
    readonly table: string;
    readonly waiterName: string;
    /** What the guests said they cannot eat (allergen keys). */
    readonly allergies: Allergen[];
    /** The check's note, when it is for this station's kind (or for every station). Absent on a cached copy. */
    readonly note?: string;
    /** A delivery: where it goes and when it is wanted (null: as soon as possible). Absent for any other order. */
    readonly delivery?: { readonly address: string; readonly wantedAt: string | null } | null;
    /** Dine in, takeaway or delivery (model/order-type): the band the kitchen tells it by. Absent on a cached copy. */
    readonly type?: Channel;
    readonly lines: ReadonlyArray<{
        id: string;
        name: string;
        quantity: number;
        note: string;
        course: number;
        /** The guest it is for, 0 when shared. */
        seat: number;
        /** Made again after it was sent: the kitchen shows it as a remake. */
        remake: boolean;
        /** The set menu it was chosen in ("Menú del día"), or null for a dish ordered on its own. Absent on a cached copy. */
        set?: string | null;
        /** The dish this is a part of, made at another station (the fries of a burger); null for a dish whole here. Absent on a cached copy. */
        dish?: string | null;
        /** What the dish contains that the guests cannot eat. */
        clash: Allergen[];
        modifiers: string[];
        status: string;
        sentAt: string;
    }>;
}

/**
 * What a station has to make: lines sent and not yet ready, oldest first, per
 * order. A line held back to finish with the rest of its course (fire by prep
 * time) is not here until its stored release time has come.
 */
export async function readKitchen(
    venueId: string,
    station: string | null,
    now = new Date()
): Promise<KitchenTicket[]> {
    const lines = await prisma.hospitalityOrderLine.findMany({
        where: {
            status: "sent",
            OR: [{ releaseAt: null }, { releaseAt: { lte: now } }],
            ...(station ? { station } : {}),
            order: { venueId, status: { in: ["open", "billed"] } }
        },
        orderBy: { sentAt: "asc" },
        include: {
            order: {
                select: {
                    id: true,
                    tableId: true,
                    label: true,
                    waiterName: true,
                    allergies: true,
                    channel: true,
                    note: true,
                    noteTarget: true
                }
            }
        },
        take: 500
    });
    const t = await hospitalityT();
    const without = (name: string) => t("extras.without", { name });
    const deliveryIds = [
        ...new Set(lines.flatMap((l) => (l.order.channel === "delivery" ? [l.orderId] : [])))
    ];
    const tableIds = [...new Set(lines.flatMap((l) => (l.order.tableId ? [l.order.tableId] : [])))];
    // A dish is checked against the guests' allergies only on checks that have any.
    const productIds = [
        ...new Set(
            lines.flatMap((l) => (l.productId && l.order.allergies.length > 0 ? [l.productId] : []))
        )
    ];
    const noted = lines.some((l) => l.order.note);
    // A part of a dish made elsewhere names the dish; a set menu's dish is named by its menu.
    const tied = [...new Set(lines.flatMap((l) => (l.setOf ? [l.setOf] : [])))];
    const [tables, products, deliveries, own, owners] = await Promise.all([
        prisma.hospitalityTable.findMany({
            where: { id: { in: tableIds } },
            select: { id: true, name: true }
        }),
        productIds.length > 0
            ? inVenueCatalog(venueId, () => prisma.hospitalityProduct.findMany({
                  where: { id: { in: productIds } },
                  select: { id: true, allergens: true }
              }))
            : [],
        deliveryIds.length > 0 ? briefsOf(deliveryIds) : new Map<string, DeliveryBrief>(),
        // Which station is the kitchen and which the bar, only when a check has a note to route.
        noted ? loadStations(prisma, venueId) : [],
        tied.length > 0
            ? prisma.hospitalityOrderLine.findMany({
                  where: { id: { in: tied } },
                  select: { id: true, status: true }
              })
            : []
    ]);
    const setMenus = new Set(owners.filter((o) => o.status === SET_STATUS).map((o) => o.id));
    const tableName = new Map(tables.map((x) => [x.id, x.name]));
    const contains = new Map(products.map((p) => [p.id, p.allergens]));
    const tickets = new Map<string, KitchenTicket>();
    for (const line of lines) {
        const ticket = tickets.get(line.orderId) ?? {
            orderId: line.orderId,
            table: (line.order.tableId && tableName.get(line.order.tableId)) || line.order.label,
            waiterName: line.order.waiterName,
            allergies: allergenList(line.order.allergies),
            type: channelOf(line.order),
            delivery: deliveries.has(line.orderId)
                ? {
                      address: deliveries.get(line.orderId)!.address,
                      wantedAt: deliveries.get(line.orderId)!.wantedAt
                  }
                : null,
            lines: []
        };
        // "2x Bacon", "No onion"; an option made at another station is on its own line there.
        const modifiers = stationLabels(line.modifiers, without);
        (ticket.lines as KitchenTicket["lines"][number][]).push({
            id: line.id,
            name: line.name,
            quantity: line.quantity,
            note: line.note,
            course: line.course,
            seat: line.seat,
            remake: line.remakeOf !== null,
            set: line.setOf && setMenus.has(line.setOf) ? line.setName || null : null,
            dish: line.setOf && !setMenus.has(line.setOf) ? line.setName || null : null,
            clash: allergenClash(
                (line.productId && contains.get(line.productId)) || [],
                line.order.allergies
            ),
            modifiers,
            status: line.status,
            // The time it has waited counts from when it was let out to the station.
            sentAt: startedAt(line.sentAt ?? line.createdAt, line.releaseAt).toISOString()
        });
        tickets.set(line.orderId, ticket);
    }
    if (!noted) return [...tickets.values()];
    const orderOf = new Map(lines.map((l) => [l.orderId, l.order]));
    const stationsOf = new Map<string, Set<string>>();
    for (const line of lines)
        stationsOf.set(line.orderId, (stationsOf.get(line.orderId) ?? new Set()).add(line.station));
    // A note for the bar stays off the kitchen's screen, and the other way round.
    return [...tickets.values()].map((ticket) => {
        const order = orderOf.get(ticket.orderId)!;
        const kinds = [...(stationsOf.get(ticket.orderId) ?? [])].map((key) =>
            stationKindOf(key, own)
        );
        const note = noteFor(order.note, readNoteTarget(order.noteTarget), kinds);
        return note ? { ...ticket, note } : ticket;
    });
}

/**
 * When the next line held back for this station (fire by prep time) is
 * released, or null when none waits. The screen reads again then: a release is
 * only a time passing, so nothing else would tell it.
 */
export async function readNextRelease(
    venueId: string,
    station: string | null,
    now = new Date()
): Promise<string | null> {
    const next = await prisma.hospitalityOrderLine.findFirst({
        where: {
            status: "sent",
            releaseAt: { gt: now },
            ...(station ? { station } : {}),
            order: { venueId, status: { in: ["open", "billed"] } }
        },
        orderBy: { releaseAt: "asc" },
        select: { releaseAt: true }
    });
    return next?.releaseAt?.toISOString() ?? null;
}

/** What a station bumped in the last half hour, for its "Recent" drawer: the latest 20 tickets. */
export async function readRecentBumps(
    venueId: string,
    station: string | null
): Promise<RecentTicket[]> {
    const now = new Date();
    // With no pass a bump serves the line, so a served line is a bump too; with one, it is the runner's.
    const pass = await passStepOf(prisma, venueId);
    const lines = await prisma.hospitalityOrderLine.findMany({
        where: {
            status: pass ? "ready" : { in: ["ready", "served"] },
            readyAt: { gte: recentSince(now) },
            ...(station ? { station } : {}),
            order: { venueId, status: { in: ["open", "billed"] } }
        },
        orderBy: { readyAt: "desc" },
        select: {
            id: true,
            orderId: true,
            name: true,
            quantity: true,
            readyAt: true,
            order: { select: { tableId: true, label: true } }
        },
        take: RECENT_LINES
    });
    const tableIds = [...new Set(lines.flatMap((l) => (l.order.tableId ? [l.order.tableId] : [])))];
    const tables =
        tableIds.length > 0
            ? await prisma.hospitalityTable.findMany({
                  where: { id: { in: tableIds } },
                  select: { id: true, name: true }
              })
            : [];
    const names = new Map(tables.map((x) => [x.id, x.name]));
    return recentBumps(
        lines.map((l) => ({
            id: l.id,
            orderId: l.orderId,
            table: (l.order.tableId && names.get(l.order.tableId)) || l.order.label,
            name: l.name,
            quantity: l.quantity,
            readyAt: l.readyAt
        })),
        now
    );
}

interface MovingLine {
    readonly orderId: string;
    readonly order: {
        readonly venueId: string;
        readonly label: string;
        readonly waiterId: string | null;
        readonly tableId: string | null;
    };
}

/** One "table waiting" per order whose lines just went ready, named by its table or its label. */
async function tellTablesWaiting(
    lines: readonly MovingLine[],
    actorId: string,
    at: Date
): Promise<void> {
    const byOrder = new Map<string, { order: MovingLine["order"]; count: number }>();
    for (const line of lines) {
        const entry = byOrder.get(line.orderId) ?? { order: line.order, count: 0 };
        entry.count += 1;
        byOrder.set(line.orderId, entry);
    }
    if (byOrder.size === 0) return;
    const tableIds = [
        ...new Set(
            [...byOrder.values()].flatMap(({ order }) => (order.tableId ? [order.tableId] : []))
        )
    ];
    const tables = tableIds.length
        ? await prisma.hospitalityTable
              .findMany({ where: { id: { in: tableIds } }, select: { id: true, name: true } })
              .catch(() => [])
        : [];
    const names = new Map(tables.map((table) => [table.id, table.name]));
    for (const [id, { order, count }] of byOrder) {
        const name = (order.tableId && names.get(order.tableId)) || order.label;
        events.tableWaiting(
            { id, venueId: order.venueId, name, waiterId: order.waiterId },
            count,
            actorId,
            at
        );
    }
}

/** Bump (ready) or recall (back to sent) lines on the kitchen display. */
export async function markLines(
    lineIds: readonly string[],
    ready: boolean,
    actor: Actor
): Promise<void> {
    const lines = await prisma.hospitalityOrderLine.findMany({
        where: { id: { in: [...lineIds] } },
        select: { orderId: true, order: { select: { venueId: true } } }
    });
    const venueId = lines[0]?.order.venueId ?? null;
    for (const line of lines) ownVenue(actor, line.order.venueId);
    const readyAt = new Date();
    // A venue with no pass (the cook or the barman takes it out): what the station finishes is served.
    const pass = await passStepOf(prisma, venueId);
    const { called, moving } = await prisma.$transaction(async (tx) => {
        // Only the lines this press moves: one already ready, pressed again, tells nobody.
        const moving = ready
            ? await tx.hospitalityOrderLine.findMany({
                  where: { id: { in: [...lineIds] }, status: "sent" },
                  select: {
                      orderId: true,
                      order: {
                          select: { venueId: true, label: true, waiterId: true, tableId: true }
                      }
                  },
                  take: 500
              })
            : [];
        // With no pass, a part of a dish made at several stations waits (ready) for the others
        // instead of being served alone; the dish is served whole when its last part is bumped.
        const orderIds = [...new Set(lines.map((l) => l.orderId))];
        const tied =
            ready && !pass
                ? await tx.hospitalityOrderLine.findMany({
                      where: { orderId: { in: orderIds }, status: { not: "void" } },
                      select: { id: true, setOf: true, status: true, station: true },
                      take: 1000
                  })
                : [];
        const parts = assemblyOf(tied);
        const held = lineIds.filter((id) => parts.has(id));
        const alone = lineIds.filter((id) => !parts.has(id));
        const done = await tx.hospitalityOrderLine.updateMany({
            where: {
                id: { in: [...(ready && !pass ? alone : lineIds)] },
                status: ready ? "sent" : pass ? "ready" : { in: ["ready", "served"] }
            },
            data: ready
                ? pass
                    ? { status: "ready", readyAt }
                    : { status: "served", readyAt, servedAt: readyAt }
                : { status: "sent", readyAt: null, servedAt: null }
        });
        let changedCount = done.count;
        if (held.length > 0) {
            changedCount += (
                await tx.hospitalityOrderLine.updateMany({
                    where: { id: { in: held }, status: "sent" },
                    data: { status: "ready", readyAt }
                })
            ).count;
            const after = await tx.hospitalityOrderLine.findMany({
                where: { orderId: { in: orderIds }, status: { not: "void" } },
                select: { id: true, setOf: true, status: true, station: true },
                take: 1000
            });
            const whole = assembledToServe(after);
            if (whole.length > 0)
                await tx.hospitalityOrderLine.updateMany({
                    where: { id: { in: whole }, status: "ready" },
                    data: { status: "served", servedAt: readyAt }
                });
        }
        if (changedCount > 0 && venueId) {
            await audit(tx, actor, {
                venueId,
                orderId: lines[0]?.orderId ?? null,
                kind: "kitchen.mark",
                payload: { lineIds, ready }
            });
            const called = await callWhenReady(tx, orderIds, actor, venueId);
            // A delivery whose last dish is ready is ready for its driver (and back in the kitchen on a recall).
            const delivered = await kitchenMoves(tx, orderIds, actor, venueId);
            return { called: called || delivered, moving };
        }
        return { called: false, moving: [] };
    });
    publishHospitalityChange({ venueId, actorId: actor.id, topic: "kitchen" });
    // A takeaway called (or recalled) by this bump changes the calling screen too, and the guest's phone.
    if (called) publishHospitalityChange({ venueId, actorId: actor.id, topic: "orders" });
    if (called && ready) void tellGuestsReady([...new Set(lines.map((l) => l.orderId))]);
    if (ready) await tellTablesWaiting(moving, actor.id, readyAt);
}

/**
 * A linked device's own discount ceiling (`maxDiscountBp`, set by its admin),
 * checked before any approval: no approver lifts it, since it limits what this
 * device may enter at all. Only a real device row has one.
 */
async function withinDeviceDiscount(venueId: string, actor: Actor, share: number): Promise<void> {
    if (!actor.device) return;
    // enigma: cast until the generated client carries maxDiscountBp.
    const device: { maxDiscountBp: number | null } | null = await (
        prisma.hospitalityDevice as any
    ).findFirst({
        where: { id: actor.id, venueId, revokedAt: null },
        select: { maxDiscountBp: true }
    });
    const max = device?.maxDiscountBp ?? null;
    if (max !== null && share > max)
        throw new HospitalityRefusal("devices.limits.discountOver", { max: String(max / 100) });
}

/**
 * A discount on the whole order or on one line; `discount: null` removes it.
 * Above what the waiters may give alone, someone whose role covers it approves
 * (model/discount-limits); who did is on the record.
 */
export async function setDiscount(
    input: DiscountInput,
    actor: Actor,
    approve: ApproveDiscount
): Promise<void> {
    const order = await prisma.hospitalityOrder.findUnique({
        where: { id: input.orderId },
        select: {
            venueId: true,
            status: true,
            rewardKind: true,
            rewardLineId: true,
            lines: {
                where: { status: { not: "void" } },
                select: {
                    id: true,
                    unitPrice: true,
                    quantity: true,
                    taxRateBp: true,
                    modifiers: true,
                    discount: true,
                    promoOff: true,
                    surcharge: true
                }
            }
        }
    });
    if (!order) throw new HospitalityRefusal("orders.gone");
    ownVenue(actor, order.venueId);
    if (order.status === "paid" || order.status === "void")
        throw new HospitalityRefusal("orders.closed");
    // A loyalty reward is that discount: it is changed by taking the reward off, never overwritten.
    if (order.rewardKind === "points" && !input.lineId)
        throw new HospitalityRefusal("loyalty.rewardOnCheck");
    if (order.rewardKind === "stamps" && input.lineId && input.lineId === order.rewardLineId)
        throw new HospitalityRefusal("loyalty.rewardOnCheck");
    const value: Discount | null = input.discount;
    let approvedBy: Approver | null = null;
    // What it takes off, for the voids and adjustments log (model/void-log): by the one pricing function.
    let taken: { off: number; gross: number } | null = null;
    if (value) {
        const priced = order.lines.map((l) => ({
            ...l,
            modifiers: readModifiers(l.modifiers),
            discount: readDiscount(l.discount)
        }));
        const line = input.lineId ? priced.find((l) => l.id === input.lineId) : null;
        if (input.lineId && !line) throw new HospitalityRefusal("orders.gone");
        const base = line ? lineGross(line) : priced.reduce((sum, l) => sum + lineTotal(l), 0);
        taken = { off: discountOf(Math.max(0, base), value), gross: Math.max(0, base) };
        const venue = await prisma.hospitalityVenue.findUnique({
            where: { id: order.venueId },
            select: { discountLimits: true }
        });
        const share = discountShare(value, base);
        await withinDeviceDiscount(order.venueId, actor, share);
        approvedBy = await approve(order.venueId, share, readLimits(venue?.discountLimits));
    }
    const discount = value ? ({ ...value } as Prisma.InputJsonValue) : Prisma.DbNull;
    await prisma.$transaction(async (tx) => {
        await touchOrder(tx, input.orderId, actor, input.version);
        if (input.lineId) {
            await tx.hospitalityOrderLine.updateMany({
                where: { id: input.lineId, orderId: input.orderId },
                data: { discount }
            });
        } else {
            await tx.hospitalityOrder.update({ where: { id: input.orderId }, data: { discount } });
        }
        // A line with a discount of its own takes no offer: the offers are worked out again.
        await repriceOrder(tx, input.orderId);
        await assertPaidCovered(tx, input.orderId);
        await audit(tx, actor, {
            venueId: order.venueId,
            orderId: input.orderId,
            subjectId: input.lineId,
            kind: "order.discount",
            payload: { discount: value, approvedBy, ...(taken ?? {}) }
        });
    });
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
}

/** The shift open at a venue, or null. */
export async function openShift(venueId: string) {
    return prisma.hospitalityShift.findFirst({
        where: { venueId, closedAt: null },
        orderBy: { openedAt: "desc" }
    });
}

/**
 * Takes payments on an order. When the order is fully paid it is closed with
 * its total stored and its simplified invoice number given. Change is the
 * device's to show: it is `tendered - amount` of a cash payment.
 */
export async function pay(
    input: PayInput,
    actor: Actor,
    extra: { readonly driverId?: string | null } = {}
): Promise<{ closed: boolean; ticketNo: string | null; due: number }> {
    const head = await prisma.hospitalityOrder.findUnique({
        where: { id: input.orderId },
        select: { venueId: true, status: true, ticketNo: true }
    });
    if (!head) throw new HospitalityRefusal("orders.gone");
    ownVenue(actor, head.venueId);
    if (head.status === "void") throw new HospitalityRefusal("orders.closed");
    const unstored = async (db: Prisma.TransactionClient | typeof prisma) => {
        const stored = await db.hospitalityPayment.findMany({
            where: { id: { in: input.payments.map((p) => p.id) } },
            select: { id: true }
        });
        const storedIds = new Set(stored.map((p) => p.id));
        return input.payments.filter((p) => !storedIds.has(p.id));
    };
    // A retry of what is already stored answers what it did, even with the till closed since.
    if (head.status === "paid") {
        // A close of nothing stores no payment, so its retry is told apart by the amounts.
        if (
            input.payments.every((p) => p.amount === 0) ||
            (await unstored(prisma)).length === 0
        )
            return standing(input.orderId);
        // Another till closed it: money in this one's hand must never read as taken.
        throw new HospitalityRefusal("orders.closed");
    }
    const shift = await openShift(head.venueId);
    if (!shift) {
        if ((await unstored(prisma)).length === 0) return standing(input.orderId);
        throw new HospitalityRefusal("till.noShift");
    }
    const venue = await prisma.hospitalityVenue.findUnique({
        where: { id: head.venueId },
        select: {
            ticketPrefix: true,
            cashRoundingCents: true,
            freeAfterPaying: true,
            tenders: true,
            country: true,
            timeZone: true,
            businessName: true,
            taxId: true
        }
    });
    // A venue tender must be this venue's and still offered; only cash and a tender that gives change are handed over for more.
    const tenders = readTenders(venue?.tenders);
    for (const p of input.payments) {
        if (p.method.startsWith("tender:")) {
            const tender = tenderOf(p.method, tenders);
            if (!tender || tender.archived) throw new HospitalityRefusal("till.tenderGone");
        }
        if (p.tendered > 0 && !givesChange(p.method, tenders))
            throw new HospitalityRefusal("till.noChange");
    }
    const year = seriesYear(venue ?? {});
    const result = await prisma.$transaction(async (tx) => {
        // No sale closes without the issuer's data a receipt must carry (model/business-data).
        if (missingForReceipt(venue ?? {}).length > 0) throw new HospitalityRefusal("till.businessData");
        // The lock: a second till paying the same table waits here and then sees this payment.
        try {
            await touchOrder(tx, input.orderId, actor);
        } catch (caught) {
            // The same payment, sent again while the first was closing the check.
            if ((await unstored(tx)).length === 0) return null;
            throw caught;
        }
        // Read again under the lock: a retry that overtook its own first send finds it stored now.
        const fresh = await unstored(tx);
        if (fresh.length === 0) return null;
        await holdShift(tx, shift.id);
        const order = await tx.hospitalityOrder.findUniqueOrThrow({
            where: { id: input.orderId },
            // A payment voided while the check was open is no longer part of what it was paid.
            include: { lines: true, payments: { where: STANDING } }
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
        const paidBefore = order.payments.reduce((s, p) => s + p.amount + p.rounding, 0);
        // Cash rounding is worked out here, never taken from the device: only a cash
        // payment of exactly the rounded rest of the check settles it with a rounding.
        const step = venue?.cashRoundingCents ?? 0;
        let rest = totals.total - paidBefore;
        const rounded = fresh.map((p) => {
            const settle = cashSettlement(rest, step);
            const rounding =
                p.method === "cash" && settle.rounding !== 0 && p.amount === settle.amount
                    ? settle.rounding
                    : 0;
            rest -= p.amount + rounding;
            return { ...p, rounding };
        });
        const paidNow = rounded.reduce((s, p) => s + p.amount + p.rounding, 0);
        if (paidBefore + paidNow > totals.total) throw new HospitalityRefusal("till.overpaid");
        // A payment of nothing only closes a check with nothing left on it (an invitation,
        // a 100% discount); if the check has something on it, the device was looking at an old one.
        // An empty check is canceled, never closed: a ticket number is only spent on something served.
        if (
            rounded.some((p) => p.amount === 0) &&
            (totals.total - paidBefore !== 0 || !order.lines.some((l) => l.status !== "void"))
        )
            throw new HospitalityRefusal("orders.changed");
        // Nothing changes hands, so nothing is stored for it: the check closes with its total of 0.
        const taken = rounded.filter((p) => p.amount > 0);
        // An item already paid for on another till cannot be paid for again.
        const paidLines = new Set(order.payments.flatMap((p) => p.lineIds));
        if (fresh.some((p) => p.lineIds.some((id) => paidLines.has(id))))
            throw new HospitalityRefusal("orders.changed");
        // A charge to a tab: the account must be this venue's, open and within its limit.
        for (const p of fresh)
            if (p.method === "account" && p.accountId)
                await chargeable(tx, p.accountId, order.venueId, p.amount);
        // A gift card pays only what it holds, and its balance comes down with the payment, or neither happens.
        for (const p of taken)
            if (p.method === "giftCard" && p.giftCode)
                await spendGiftCard(
                    tx,
                    {
                        code: p.giftCode,
                        amount: p.amount,
                        paymentId: p.id,
                        orderId: order.id,
                        venueId: order.venueId,
                        shiftId: shift.id
                    },
                    actor
                );
        const closes = paidBefore + paidNow === totals.total;
        await tx.hospitalityPayment.createMany({
            data: taken.map((p) => ({
                id: p.id,
                orderId: order.id,
                shiftId: shift.id,
                method: p.method,
                amount: p.amount,
                rounding: p.rounding,
                tip: p.tip,
                tendered: p.tendered,
                lineIds: p.lineIds,
                accountId: p.method === "account" ? p.accountId : null,
                byId: actor.device ? null : actor.id,
                byName: actor.name,
                // Collected at a delivery's door: the driver owes it to the drawer.
                driverId: extra.driverId ?? null
            }))
        });
        for (const p of taken) {
            await audit(tx, actor, {
                venueId: order.venueId,
                orderId: order.id,
                shiftId: shift.id,
                subjectId: p.id,
                kind: "payment.add",
                payload: {
                    method: p.method,
                    amount: p.amount,
                    rounding: p.rounding,
                    tip: p.tip,
                    tendered: p.tendered,
                    lineIds: p.lineIds,
                    accountId: p.accountId,
                    driverId: extra.driverId ?? null
                }
            });
        }
        let ticketNo: string | null = null;
        if (closes) {
            const n = await nextNumber(tx, `${order.venueId}:ticket:${year}`);
            ticketNo = `${venue?.ticketPrefix ?? "T"}${year}-${String(n).padStart(6, "0")}`;
            await tx.hospitalityOrder.update({
                where: { id: order.id },
                data: {
                    status: "paid",
                    ticketNo,
                    total: totals.total,
                    shiftId: shift.id,
                    closedAt: new Date()
                }
            });
            await audit(tx, actor, {
                venueId: order.venueId,
                orderId: order.id,
                shiftId: shift.id,
                kind: "order.paid",
                payload: { ticketNo, total: totals.total }
            });
            // The customer's card: the reward it held is spent, and what it paid earns.
            await settleLoyalty(tx, order, totals, actor);
            // The voucher on the check is spent with it.
            await spendVoucher(tx, order, actor);
            // The guests leave: the table shows it needs cleaning until someone marks it,
            // unless its room is a bar or, when the room says nothing, the venue frees a paid table at once.
            await leaveTable(tx, order.tableId, venue?.freeAfterPaying);
        }
        return {
            closed: closes,
            ticketNo,
            due: Math.max(0, totals.total - paidBefore - paidNow),
            paymentIds: fresh.map((p) => p.id)
        };
    });
    if (result) {
        publishHospitalityChange({ venueId: head.venueId, actorId: actor.id, topic: "cash" });
        const { paymentIds, ...answer } = result;
        events.billPaid(input.orderId, head.venueId, answer.due, answer.closed, paymentIds);
        // A closed check takes the stock of anything never sent (lib/stock).
        if (answer.closed) await takeStock(head.venueId, { orderId: input.orderId }, actor);
        return answer;
    }
    return standing(input.orderId);
}

/** Nothing new to take: the check as it stands. */
async function standing(
    orderId: string
): Promise<{ closed: boolean; ticketNo: string | null; due: number }> {
    const now = await prisma.hospitalityOrder.findUniqueOrThrow({
        where: { id: orderId },
        include: {
            lines: true,
            payments: { where: STANDING, select: { amount: true, rounding: true } }
        }
    });
    const totals = orderTotals(
        now.lines.map((l) => ({
            ...l,
            modifiers: Array.isArray(l.modifiers) ? (l.modifiers as never) : [],
            discount: readDiscount(l.discount)
        })),
        readDiscount(now.discount),
        now.taxIncluded,
        now.serviceBp
    );
    const paid = now.payments.reduce((s, p) => s + p.amount + p.rounding, 0);
    return {
        closed: now.status === "paid",
        ticketNo: now.ticketNo,
        due: now.status === "paid" ? 0 : Math.max(0, totals.total - paid)
    };
}

/**
 * A delivery paid at the customer's door, as its driver collected it: what
 * is owed, by cash (rounded as the venue rounds cash, the note the customer
 * paid with as what was handed over) or by card, with the driver on the
 * payment so the Z counts what each driver owes the drawer. The payment's id
 * is the device's, so a replayed "delivered" pays nothing twice.
 */
export async function collectAtDoor(
    input: {
        orderId: string;
        paymentId: string;
        method: "cash" | "card";
        due: number;
        changeFor: number;
        driverId: string | null;
    },
    actor: Actor
): Promise<void> {
    const order = await prisma.hospitalityOrder.findUnique({
        where: { id: input.orderId },
        select: { venueId: true }
    });
    if (!order) throw new HospitalityRefusal("orders.gone");
    const venue = await prisma.hospitalityVenue.findUnique({
        where: { id: order.venueId },
        select: { cashRoundingCents: true }
    });
    const amount =
        input.method === "cash"
            ? cashSettlement(input.due, venue?.cashRoundingCents ?? 0).amount
            : input.due;
    const tendered = input.method === "cash" && input.changeFor > amount ? input.changeFor : 0;
    await pay(
        {
            orderId: input.orderId,
            payments: [
                {
                    id: input.paymentId,
                    method: input.method,
                    amount,
                    tip: 0,
                    tendered,
                    lineIds: [],
                    accountId: null
                }
            ]
        },
        actor,
        { driverId: input.driverId }
    );
}

/** The bill asked for: the table shows it, nothing else changes. */
export async function markBilled(orderId: string, actor: Actor): Promise<void> {
    const order = await prisma.hospitalityOrder.findUnique({
        where: { id: orderId },
        select: { venueId: true }
    });
    if (!order) throw new HospitalityRefusal("orders.gone");
    ownVenue(actor, order.venueId);
    await prisma.$transaction(async (tx) => {
        await touchOrder(tx, orderId, actor);
        await tx.hospitalityOrder.update({ where: { id: orderId }, data: { status: "billed" } });
        await audit(tx, actor, { venueId: order.venueId, orderId, kind: "order.billed" });
    });
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
}

export async function startShift(venueId: string, float: number, actor: Actor) {
    if (await openShift(venueId)) throw new HospitalityRefusal("till.shiftOpen");
    try {
        const shift = await prisma.$transaction(async (tx) => {
            const made = await tx.hospitalityShift.create({
                data: {
                    venueId,
                    float,
                    openedById: actor.device ? null : actor.id,
                    openedByName: actor.name
                },
                select: { id: true }
            });
            await audit(tx, actor, {
                venueId,
                shiftId: made.id,
                kind: "shift.open",
                payload: { float }
            });
            return made;
        });
        publishHospitalityChange({ venueId, actorId: actor.id, topic: "cash" });
        return shift.id;
    } catch (caught) {
        // Two tills opening at once: the database keeps one open shift per venue.
        if (caught instanceof Prisma.PrismaClientKnownRequestError && caught.code === "P2002")
            throw new HospitalityRefusal("till.shiftOpen");
        throw caught;
    }
}

/**
 * Cash put in, taken out or dropped. Recorded once per id; the drawer on the
 * till printer opens for it when the move is sent as it is made, never when a
 * queued one lands later (`kicksDrawerNow`). The answer is what the drawer did,
 * null when it was not asked to open.
 */
export async function moveCash(
    input: CashMoveInput,
    actor: Actor
): Promise<{ drawer: PrintOutcome | null }> {
    ownVenue(actor, input.venueId);
    const shift = await openShift(input.venueId);
    if (!shift) throw new HospitalityRefusal("till.noShift");
    const fresh = await prisma.$transaction(async (tx) => {
        await holdShift(tx, shift.id);
        const made = await tx.hospitalityCashMove.createMany({
            data: [
                {
                    id: input.id,
                    shiftId: shift.id,
                    kind: input.kind,
                    amount: input.amount,
                    reason: input.reason,
                    byId: actor.device ? null : actor.id,
                    byName: actor.name
                }
            ],
            skipDuplicates: true
        });
        if (made.count > 0) {
            await audit(tx, actor, {
                venueId: input.venueId,
                shiftId: shift.id,
                subjectId: input.id,
                kind: "cash.move",
                payload: { kind: input.kind, amount: input.amount, reason: input.reason }
            });
        }
        return made.count > 0;
    });
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "cash" });
    if (!fresh || !kicksDrawerNow(input.madeAt, Date.now())) return { drawer: null };
    return { drawer: await quietly("drawer", () => kickDrawer(input.venueId, `cash:${input.id}`)) };
}

/**
 * Opens the drawer with nothing sold ("no sale"), for a manager: the reason
 * and who did it go into the audit log first, so the drawer never opens
 * without its record. The id is the till's: a retry records once and opens
 * once (the kick's key is the same id). Allowed with the till closed too;
 * the record then belongs to no shift.
 */
export async function openDrawerNoSale(
    input: NoSaleInput,
    actor: Actor
): Promise<{ drawer: PrintOutcome }> {
    ownVenue(actor, input.venueId);
    const shift = await openShift(input.venueId);
    await prisma.$transaction(async (tx) => {
        const seen = await tx.hospitalityAuditEvent.findFirst({
            where: { venueId: input.venueId, kind: "drawer.open", subjectId: input.id },
            select: { id: true }
        });
        if (seen) return;
        await audit(tx, actor, {
            venueId: input.venueId,
            shiftId: shift?.id ?? null,
            subjectId: input.id,
            kind: "drawer.open",
            payload: { reason: input.reason }
        });
    });
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "cash" });
    return { drawer: await kickDrawer(input.venueId, `drawer:${input.id}`) };
}

/** The venue's tip pool: none until a manager picks one. */
async function venuePool(venueId: string): Promise<TipPool> {
    const row = await prisma.hospitalityVenue.findUnique({
        where: { id: venueId },
        select: { tipPool: true }
    });
    return readTipPool(row?.tipPool);
}

/** The most names one shift's pool reads (profiles and people seen acting). */
const POOL_CAP = 500;

/**
 * Who worked a shift, for its tip pool: every staff profile of the venue whose
 * name acted during the shift (took an order, sent a round, marked a dish in
 * the kitchen, took a payment) or was named on one of its checks, with its
 * role. A Polaris account or a device acting under its own name has no
 * profile and takes no share. Minutes are left out: clock-in, once it exists,
 * hands them over here and the split goes by hours by itself.
 */
export async function poolMembers(
    shift: { venueId: string; openedAt: Date; closedAt?: Date | null },
    named: readonly string[]
): Promise<PoolMember[]> {
    const [profiles, actors] = await Promise.all([
        prisma.hospitalityStaff.findMany({
            where: worksAt(shift.venueId),
            select: { name: true, role: true },
            orderBy: { createdAt: "asc" },
            take: POOL_CAP
        }),
        prisma.hospitalityAuditEvent.findMany({
            where: {
                venueId: shift.venueId,
                at: { gte: shift.openedAt, lt: shift.closedAt ?? new Date() },
                actorName: { not: "" }
            },
            select: { actorName: true },
            distinct: ["actorName"],
            take: POOL_CAP
        })
    ]);
    const worked = new Set(
        [...actors.map((a) => a.actorName), ...named]
            .map((n) => n.trim().toLowerCase())
            .filter(Boolean)
    );
    return profiles
        .filter((p) => worked.has(p.name.trim().toLowerCase()))
        .map((p) => ({ name: p.name, role: p.role }));
}

async function reportOf(shift: {
    id: string;
    float: number;
    venueId: string;
    openedAt?: Date;
    closedAt?: Date | null;
}): Promise<ShiftReport> {
    const [
        orders,
        payments,
        moves,
        settlements,
        refunds,
        offlineRefused,
        tenders,
        rule,
        giftSales
    ] = await Promise.all([
        prisma.hospitalityOrder.findMany({
            where: { shiftId: shift.id },
            include: {
                lines: true,
                payments: { where: STANDING, select: { amount: true, rounding: true } }
            },
            take: 10_000
        }),
        prisma.hospitalityPayment.findMany({
            where: { shiftId: shift.id },
            select: {
                method: true,
                amount: true,
                tip: true,
                rounding: true,
                tendered: true,
                byName: true,
                driverId: true,
                order: { select: { waiterName: true } }
            }
        }),
        prisma.hospitalityCashMove.findMany({
            where: { shiftId: shift.id },
            select: { kind: true, amount: true }
        }),
        prisma.hospitalityAccountSettlement.findMany({
            where: { shiftId: shift.id },
            select: { method: true, amount: true }
        }),
        prisma.hospitalityRefund.findMany({
            where: { shiftId: shift.id },
            select: {
                kind: true,
                method: true,
                amount: true,
                tip: true,
                confirmation: true,
                payment: {
                    select: {
                        rounding: true,
                        byName: true,
                        driverId: true,
                        order: { select: { waiterName: true } }
                    }
                }
            }
        }),
        prisma.hospitalityAuditEvent.count({
            where: { shiftId: shift.id, kind: "offline.refused" }
        }),
        venueTenders(shift.venueId),
        venuePool(shift.venueId),
        shiftGiftSales(shift.id)
    ]);
    const named = [
        ...orders.map((o) => o.waiterName ?? ""),
        ...payments.map((p) => p.order?.waiterName || p.byName)
    ];
    const pool =
        rule.mode === "none"
            ? undefined
            : {
                  rule,
                  members: await poolMembers(
                      {
                          venueId: shift.venueId,
                          openedAt: shift.openedAt ?? new Date(0),
                          closedAt: shift.closedAt
                      },
                      named
                  )
              };
    // Deliveries: their fee lines (to sum the fees) and the drivers who collected at the door, by name.
    const driverIds = [
        ...new Set(
            [...payments, ...refunds.map((r) => r.payment)].flatMap((p) =>
                p?.driverId ? [p.driverId] : []
            )
        )
    ];
    const deliveryIds = orders.filter((o) => o.channel === "delivery").map((o) => o.id);
    const [drivers, deliveries] = await Promise.all([
        driverIds.length
            ? prisma.hospitalityStaff.findMany({
                  where: { id: { in: driverIds } },
                  select: { id: true, name: true }
              })
            : [],
        deliveryIds.length
            ? prisma.hospitalityDelivery.findMany({
                  where: { orderId: { in: deliveryIds } },
                  select: { orderId: true, feeLineId: true }
              })
            : []
    ]);
    const driverName = new Map(drivers.map((d) => [d.id, d.name]));
    const feeLine = new Map(deliveries.map((d) => [d.orderId, d.feeLineId]));
    const drawer = tenderRules(tenders).drawer;
    // What each method outside the drawer should add up to, and the shift's voids: best-effort, a report without them still closes.
    const voids = await shiftVoids(
        shift.id,
        orders.map((o) => o.id)
    ).catch(() => undefined);
    const methodsExpected = methodTakings({ payments, settlements, giftSales, refunds, drawer });
    const report = shiftReport({
        pool,
        float: shift.float,
        drawer,
        payments: payments.map((p) => ({
            method: p.method,
            amount: p.amount,
            tip: p.tip,
            rounding: p.rounding,
            tendered: p.tendered,
            staff: p.order?.waiterName || p.byName,
            ...(p.driverId ? { driver: driverName.get(p.driverId) ?? "" } : {})
        })),
        moves,
        settlements,
        giftSales,
        refunds: refunds.map(({ payment, ...r }) => ({
            ...r,
            ...(payment
                ? {
                      rounding: payment.rounding,
                      staff: payment.order?.waiterName || payment.byName,
                      ...(payment.driverId
                          ? { driver: driverName.get(payment.driverId) ?? "" }
                          : {})
                  }
                : {})
        })),
        offlineRefused,
        orders: orders.map((o) => {
            const lines = o.lines.map((l) => ({
                ...l,
                modifiers: Array.isArray(l.modifiers) ? (l.modifiers as never) : [],
                discount: readDiscount(l.discount)
            }));
            const totals = orderTotals(lines, readDiscount(o.discount), o.taxIncluded, o.serviceBp);
            return {
                status: o.status,
                total: o.total,
                paid: o.payments.reduce((s, p) => s + p.amount + p.rounding, 0),
                covers: o.covers,
                discounts: totals.discounts,
                promotions: totals.promotions,
                service: totals.service,
                taxes: totals.taxes,
                channel: channelOf(o),
                deliveryFee: lines
                    .filter((l) => l.id === feeLine.get(o.id) && l.status !== "void")
                    .reduce((sum, l) => sum + lineTotal(l), 0),
                lines: lines
                    .filter((l) => l.status !== "void")
                    .map((l) => ({
                        name: l.name,
                        quantity: l.quantity,
                        total: lineTotal(l),
                        taxRateBp: l.taxRateBp
                    }))
            };
        })
    });
    return { ...report, methodsExpected, ...(voids ? { voids } : {}) };
}

/** The X report: the open shift so far. Closes nothing. */
export async function xReport(venueId: string) {
    const shift = await openShift(venueId);
    if (!shift) return null;
    return {
        shift: {
            id: shift.id,
            openedAt: shift.openedAt.toISOString(),
            openedByName: shift.openedByName,
            float: shift.float
        },
        report: await reportOf(shift)
    };
}

/** The checks still open at a venue and what is left on them: they pass to the next shift. */
export async function carriedOver(venueId: string): Promise<{ count: number; due: number }> {
    const open = await prisma.hospitalityOrder.findMany({
        where: { venueId, status: { in: LIVE } },
        select: {
            discount: true,
            taxIncluded: true,
            serviceBp: true,
            lines: true,
            payments: { where: STANDING, select: { amount: true, rounding: true } }
        },
        take: 10_000
    });
    let due = 0;
    for (const o of open) {
        const lines = o.lines.map((l) => ({
            ...l,
            modifiers: readModifiers(l.modifiers),
            discount: readDiscount(l.discount)
        }));
        const total = orderTotals(
            lines,
            readDiscount(o.discount),
            o.taxIncluded,
            o.serviceBp
        ).total;
        due += Math.max(0, total - o.payments.reduce((sum, p) => sum + p.amount + p.rounding, 0));
    }
    return { count: open.length, due };
}

/** How many money rows a shift holds: what a report read, to know whether more landed since. */
async function shiftMarks(
    db: Prisma.TransactionClient | typeof prisma,
    shiftId: string
): Promise<string> {
    const where = { shiftId };
    const counts = await Promise.all([
        db.hospitalityPayment.count({ where }),
        db.hospitalityRefund.count({ where }),
        db.hospitalityCashMove.count({ where }),
        db.hospitalityAccountSettlement.count({ where })
    ]);
    return counts.join(":");
}

/** Money landed while the Z was being worked out: it is worked out again. */
class ShiftMoved extends Error {}

async function closeOnce(
    venueId: string,
    counted: number,
    actor: Actor,
    methodCounted: Readonly<Record<string, number>> = {}
) {
    const shift = await openShift(venueId);
    if (!shift) throw new HospitalityRefusal("till.noShift");
    const marks = await shiftMarks(prisma, shift.id);
    const [report, carried] = await Promise.all([reportOf(shift), carriedOver(venueId)]);
    const expected = report.expected;
    // Only the methods this shift could take are kept; a count for anything else is a typo, not money.
    const counts = readCounts(methodCounted);
    const byMethod = methodCounts(report.methodsExpected ?? [], counts);
    const closedAt = new Date();
    const zNumber = await prisma.$transaction(async (tx) => {
        // Only an open shift closes: a second Z at the same moment is refused (and its number
        // rolled back with it), never a renumbered one. A closed shift is immutable in the database.
        const n = await nextNumber(tx, `${venueId}:z`);
        const closing = await tx.hospitalityShift.updateMany({
            where: { id: shift.id, closedAt: null },
            data: {
                closedAt,
                closedById: actor.device ? null : actor.id,
                closedByName: actor.name,
                counted,
                expected,
                zNumber: n,
                ...(byMethod.length
                    ? { counts: Object.fromEntries(byMethod.map((m) => [m.method, m.counted])) }
                    : {})
            }
        });
        if (closing.count === 0) throw new HospitalityRefusal("till.noShift");
        // The row is locked now: whatever holds the shift has committed, and nothing more lands.
        if ((await shiftMarks(tx, shift.id)) !== marks) throw new ShiftMoved();
        // The split is kept with the close: a reprint, and the sales report, read what was handed out that night.
        await audit(tx, actor, {
            venueId,
            shiftId: shift.id,
            kind: "shift.close",
            payload: {
                zNumber: n,
                counted,
                expected,
                carried,
                tipSplit: report.tipSplit,
                ...(byMethod.length ? { methods: byMethod } : {})
            }
        });
        return n;
    });
    publishHospitalityChange({ venueId, actorId: actor.id, topic: "cash" });
    events.shiftClosed(shift.id, venueId, zNumber, counted, expected);
    void tellZClosed({
        venueId,
        shiftId: shift.id,
        zNumber,
        sales: report.sales,
        counted,
        expected
    });
    const paper = {
        zNumber,
        openedAt: shift.openedAt,
        closedAt,
        openedByName: shift.openedByName,
        closedByName: actor.name,
        counted,
        expected,
        methods: byMethod
    };
    // The Z prints as the button says; a printer that is off never undoes the close (the screen offers it again).
    const printed = await quietly("z report", () =>
        printShift({ venueId, shiftId: shift.id, report, carried, shift: paper }, false)
    );
    return {
        shiftId: shift.id,
        zNumber,
        counted,
        expected,
        difference: counted - expected,
        methods: byMethod,
        report,
        carried,
        printed: printed as PrintOutcome | null
    };
}

/**
 * The Z report: closes the shift with what was counted (counted blind - the
 * screen never shows the expected figure before the count is entered) and
 * gives it the venue's next Z number. Orders still open stay open and are
 * taken by the next shift: that is the handover.
 */
export async function closeShift(
    venueId: string,
    counted: number,
    actor: Actor,
    methodCounted: Readonly<Record<string, number>> = {}
) {
    for (let attempt = 1; ; attempt += 1) {
        try {
            return await closeOnce(venueId, counted, actor, methodCounted);
        } catch (caught) {
            if (!(caught instanceof ShiftMoved) || attempt >= 3) throw caught;
        }
    }
}

/** A closed shift's Z, printed again (marked as a copy). Another venue's device finds nothing. */
export async function reprintZ(shiftId: string, actor: Actor): Promise<PrintOutcome> {
    const shift = await prisma.hospitalityShift.findUnique({ where: { id: shiftId } });
    if (
        !shift ||
        !shift.closedAt ||
        shift.zNumber === null ||
        (actor.device && actor.venueId !== shift.venueId)
    )
        throw new HospitalityRefusal("till.noShift");
    const [report, closing] = await Promise.all([
        reportOf(shift),
        prisma.hospitalityAuditEvent.findFirst({
            where: { shiftId, kind: "shift.close" },
            select: { payload: true }
        })
    ]);
    const payload = closing?.payload as {
        carried?: { count?: unknown; due?: unknown };
        tipSplit?: unknown;
    } | null;
    const stored = payload?.carried;
    const carried = { count: Number(stored?.count) || 0, due: Number(stored?.due) || 0 };
    const kept = storedSplit(payload?.tipSplit);
    const paper = {
        zNumber: shift.zNumber,
        openedAt: shift.openedAt,
        closedAt: shift.closedAt,
        openedByName: shift.openedByName,
        closedByName: shift.closedByName,
        counted: shift.counted ?? 0,
        expected: shift.expected ?? 0,
        methods: methodCounts(report.methodsExpected ?? [], readCounts(shift.counts))
    };
    return printShift(
        {
            venueId: shift.venueId,
            shiftId,
            report: kept ? { ...report, tipSplit: kept } : report,
            carried,
            shift: paper
        },
        true
    );
}

/** The open shift's X report on the till printer. Refused when no shift is open: there is nothing to report. */
export async function printXReport(venueId: string): Promise<PrintOutcome> {
    const shift = await openShift(venueId);
    if (!shift) throw new HospitalityRefusal("till.noShift");
    const [report, open] = await Promise.all([reportOf(shift), carriedOver(venueId)]);
    return printX({
        venueId,
        shiftId: shift.id,
        report,
        open,
        shift: { openedAt: shift.openedAt, openedByName: shift.openedByName }
    });
}

/** One closed shift in the list of past Z reports. */
export interface ClosedShift {
    readonly shiftId: string;
    readonly zNumber: number;
    readonly openedAt: string;
    readonly closedAt: string;
    readonly closedByName: string;
    readonly counted: number;
    readonly expected: number;
    /** What the other methods' counts were off by, summed (counted - expected); 0 when only cash was counted. */
    readonly methodsDifference?: number;
    /** How many other methods were counted at the close. */
    readonly methodsCounted?: number;
}

/** How many past Z reports one page of the list holds. */
export const CLOSED_PAGE = 30;

/**
 * A venue's past Z reports, newest first, a page at a time: `before` is the
 * last Z number of the page already shown. Reads the closed shifts only, on
 * the (venueId, zNumber) order the numbering already keeps.
 */
export async function closedShifts(
    venueId: string,
    before?: number
): Promise<{ shifts: ClosedShift[]; more: boolean }> {
    const rows = await prisma.hospitalityShift.findMany({
        where: {
            venueId,
            closedAt: { not: null },
            zNumber: before === undefined ? { not: null } : { not: null, lt: before }
        },
        orderBy: { zNumber: "desc" },
        take: CLOSED_PAGE + 1,
        select: {
            id: true,
            zNumber: true,
            openedAt: true,
            closedAt: true,
            closedByName: true,
            counted: true,
            expected: true
        }
    });
    // The per-method differences were stored with each close (the audit row is append-only): read them for this page only.
    const closes = rows.length
        ? await Promise.resolve()
              .then(() =>
                  prisma.hospitalityAuditEvent.findMany({
                      where: { shiftId: { in: rows.map((r) => r.id) }, kind: "shift.close" },
                      select: { shiftId: true, payload: true }
                  })
              )
              .catch(() => [])
        : [];
    const methodsOf = new Map(
        closes.map((c) => [
            c.shiftId,
            storedMethods((c.payload as { methods?: unknown } | null)?.methods)
        ])
    );
    return {
        more: rows.length > CLOSED_PAGE,
        shifts: rows.slice(0, CLOSED_PAGE).map((r) => ({
            shiftId: r.id,
            zNumber: r.zNumber ?? 0,
            openedAt: r.openedAt.toISOString(),
            closedAt: (r.closedAt ?? r.openedAt).toISOString(),
            closedByName: r.closedByName ?? "",
            counted: r.counted ?? 0,
            expected: r.expected ?? 0,
            methodsDifference: (methodsOf.get(r.id) ?? []).reduce(
                (sum, m) => sum + m.difference,
                0
            ),
            methodsCounted: (methodsOf.get(r.id) ?? []).length
        }))
    };
}

/** The split a close stored, read total: anything unreadable is none (the report works it out again). */
export function storedSplit(raw: unknown): TipSplit | null {
    if (!raw || typeof raw !== "object") return null;
    const x = raw as Record<string, unknown>;
    const modes = ["hours", "equal", "points"] as const;
    const mode = modes.find((m) => m === x.mode);
    if (!mode || typeof x.amount !== "number" || !Array.isArray(x.shares)) return null;
    const shares = x.shares.flatMap((s) => {
        const row = s as Record<string, unknown> | null;
        return row && typeof row.name === "string" && Number.isInteger(row.amount)
            ? [{ name: row.name, amount: row.amount as number }]
            : [];
    });
    const rule =
        typeof x.rule === "string" && ["none", "equal", "hours", "points"].includes(x.rule)
            ? (x.rule as TipSplit["rule"])
            : "none";
    return { amount: x.amount, mode, rule, fellBack: x.fellBack === true, shares };
}

/** The per-method counts a close stored, read total. */
export function storedMethods(
    raw: unknown
): { method: string; expected: number; counted: number; difference: number }[] {
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((m) => {
        const row = m as Record<string, unknown> | null;
        return row &&
            typeof row.method === "string" &&
            Number.isSafeInteger(row.expected) &&
            Number.isSafeInteger(row.counted) &&
            Number.isSafeInteger(row.difference)
            ? [
                  {
                      method: row.method,
                      expected: row.expected as number,
                      counted: row.counted as number,
                      difference: row.difference as number
                  }
              ]
            : [];
    });
}
