/**
 * Holds an action to the venues its caller may work in, whatever the action
 * names: a venue, or anything that lives in one (a check, a table, a device, a
 * stock count). `ownVenue` decides - another organization's venue, or another
 * venue than a linked device's own, answers as if it did not exist.
 *
 * Every server action that takes such an id runs its work through `scoped`. A
 * key of the input named below is checked on its own; an ambiguous one (`id`)
 * is named by the action. An id that stores nothing is left to the action,
 * which answers that it is gone.
 *
 * The menu, stock items, suppliers and printers are one deployment's, shared
 * by every venue, so they are not held here.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { ownVenue, type Actor } from "./audit";

type Ids = readonly string[];
/** The venue of each stored row among `ids`. */
type Read = (ids: string[]) => Promise<ReadonlyArray<{ readonly venueId: string } | null>>;

const byId = (ids: string[]) => ({ where: { id: { in: ids } }, select: { venueId: true } });
const inOrder = { select: { order: { select: { venueId: true } } } } as const;

const VENUES: Record<string, Read | null> = {
    venueId: null,
    orderId: (ids) => prisma.hospitalityOrder.findMany(byId(ids)),
    lineId: async (ids) => (await prisma.hospitalityOrderLine.findMany({ where: { id: { in: ids } }, ...inOrder })).map((l) => l.order),
    refundId: async (ids) => (await prisma.hospitalityRefund.findMany({ where: { id: { in: ids } }, ...inOrder })).map((r) => r.order),
    tableId: async (ids) => (await prisma.hospitalityTable.findMany({ where: { id: { in: ids } }, select: { room: { select: { venueId: true } } } })).map((t) => t.room),
    roomId: (ids) => prisma.hospitalityRoom.findMany(byId(ids)),
    areaId: (ids) => prisma.hospitalityArea.findMany(byId(ids)),
    promotionId: (ids) => prisma.hospitalityPromotion.findMany(byId(ids)),
    deviceId: (ids) => prisma.hospitalityDevice.findMany(byId(ids)),
    stationId: (ids) => prisma.hospitalityStation.findMany(byId(ids)),
    messageId: (ids) => prisma.hospitalityStationMessage.findMany(byId(ids)),
    shiftId: (ids) => prisma.hospitalityShift.findMany(byId(ids)),
    accountId: (ids) => prisma.hospitalityAccount.findMany(byId(ids)),
    cardId: (ids) => prisma.hospitalityGiftCard.findMany(byId(ids)),
    staffId: (ids) => prisma.hospitalityStaff.findMany(byId(ids)),
    invoiceId: (ids) => prisma.hospitalityInvoice.findMany(byId(ids)),
    reservationId: (ids) => prisma.hospitalityReservation.findMany(byId(ids)),
    countId: (ids) => prisma.hospitalityStockCount.findMany(byId(ids)),
    purchaseId: (ids) => prisma.hospitalityPurchaseOrder.findMany(byId(ids)),
    roundId: (ids) => prisma.hospitalityGuestRound.findMany(byId(ids)),
    callId: (ids) => prisma.hospitalityGuestCall.findMany(byId(ids)),
    moveId: async (ids) =>
        (await prisma.hospitalityVenueMove.findMany({ where: { id: { in: ids } }, select: { fromVenueId: true, toVenueId: true } })).flatMap((m) => [{ venueId: m.fromVenueId }, { venueId: m.toVenueId }])
};

/** Input keys that name the same thing under another name. */
const ALIASES: Record<string, string> = {
    fromVenueId: "venueId",
    toVenueId: "venueId",
    groupVenueId: "venueId",
    orderIds: "orderId",
    lineIds: "lineId",
    roomIds: "roomId"
};

/** `moveId` names a gift card's own move on a top-up: only an action that says so means a venue move. */
const EXPLICIT_ONLY = new Set(["moveId"]);

export async function reach(actor: Actor, input: object, named: Record<string, string | Ids | null | undefined> = {}): Promise<void> {
    if (!actor.device && !actor.barred?.size) return;
    const wanted = new Map<string, Set<string>>();
    const want = (key: string, value: unknown) => {
        const kind = ALIASES[key] ?? key;
        if (!(kind in VENUES)) return;
        const ids = wanted.get(kind) ?? new Set<string>();
        for (const id of Array.isArray(value) ? value : [value]) if (typeof id === "string" && id) ids.add(id);
        wanted.set(kind, ids);
    };
    for (const [key, value] of Object.entries(input)) if (!EXPLICIT_ONLY.has(key)) want(key, value);
    for (const [key, value] of Object.entries(named)) want(key, value);
    for (const [kind, ids] of wanted) {
        if (ids.size === 0) continue;
        const read = VENUES[kind];
        if (!read) for (const venueId of ids) ownVenue(actor, venueId);
        else for (const row of await read([...ids])) if (row) ownVenue(actor, row.venueId);
    }
}

/** An action's work, run only once everything its input names is within the caller's reach. */
export function scoped<T>(input: object, work: (user: Actor) => Promise<T>, named?: Record<string, string | Ids | null | undefined>): (user: Actor) => Promise<T> {
    return async (user) => {
        await reach(user, input, named);
        return work(user);
    };
}
