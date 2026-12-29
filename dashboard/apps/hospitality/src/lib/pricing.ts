/**
 * The one place a check's prices come from on the server: the price of a
 * product in an area (catalog -> venue -> area), the area's surcharge, the
 * promotions on the check, and what moving a check to another area changes.
 * Every write that changes what a check holds calls `repriceOrder` inside its
 * own transaction, so the promotion on each line is always the one the
 * stored lines earn.
 */

import { z } from "zod";
import { readModifiers } from "./orders";
import { Prisma } from "@polaris/db";
import { prisma, inVenueCatalog } from "./catalog-owner";
import { STANDING } from "./audit";
import { areaItem, type AreaItem } from "../model/area-menu";
import { channelOf, clockAt, readSchedule, venueZone, type Schedule } from "../model/availability";
import { keepDeliveryFee } from "./delivery";
import { lineTotal, unitWithModifiers, type PricedModifier } from "../model/pricing";
import { applyPromotions, surchargeOf, type Promotion, type PromoLine } from "../model/promotions";
import { SET_STATUS } from "../model/set-menus";
import { voucherOnCheck } from "./voucher-pricing";
import { sharedGroups } from "./modifier-sets";
import { modifierGroupSchema } from "../model/schemas";
import { priceAt, readDayPrices } from "../model/menu-days";
import { repriceChosen, setRefsOf, withShared } from "../model/modifiers";

type Db = Prisma.TransactionClient | typeof prisma;

export const AREA_SELECT = {
    id: true,
    menuMode: true,
    surchargeKind: true,
    surchargeValue: true,
    minimumSpend: true
} as const;
export type AreaPricing = {
    id: string;
    menuMode: string;
    surchargeKind: string;
    surchargeValue: number;
    minimumSpend: number;
};

/** The area a table belongs to (through its room), or null for none / a takeaway. */
export async function areaOfTable(db: Db, tableId: string | null): Promise<AreaPricing | null> {
    if (!tableId) return null;
    const table = await db.hospitalityTable.findUnique({
        where: { id: tableId },
        select: { room: { select: { areaId: true } } }
    });
    const areaId = table?.room.areaId;
    if (!areaId) return null;
    return db.hospitalityArea.findUnique({ where: { id: areaId }, select: AREA_SELECT });
}

/**
 * The area a check sells at: its table's (through the room) when it has one,
 * else the one it was opened with - a delivery-only brand on a takeaway or a
 * delivery. Null: the venue's own prices.
 */
export async function areaOfOrder(
    db: Db,
    order: { readonly tableId: string | null; readonly areaId?: string | null }
): Promise<AreaPricing | null> {
    if (order.tableId) return areaOfTable(db, order.tableId);
    return order.areaId
        ? db.hospitalityArea.findUnique({ where: { id: order.areaId }, select: AREA_SELECT })
        : null;
}

/** An area's own prices from its override rows: a row with no price (hours only) inherits. */
export function pricesOf(
    rows: ReadonlyArray<{ readonly productId: string; readonly price: number | null }>
): Record<string, number> {
    return Object.fromEntries(
        rows.flatMap((o) => (o.price === null ? [] : [[o.productId, o.price]]))
    );
}

/** An area's own selling hours from its override rows, read total: an unreadable one is left out (always). */
export function hoursOf(
    rows: ReadonlyArray<{ readonly productId: string; readonly schedule: unknown }>
): Record<string, Schedule> {
    return Object.fromEntries(
        rows.flatMap((o) => {
            const hours = readSchedule(o.schedule);
            return hours ? [[o.productId, hours]] : [];
        })
    );
}

export interface ProductRow {
    readonly id: string;
    readonly price: number;
    readonly available: boolean;
    readonly areaId: string | null;
    readonly schedule?: unknown;
}

/** Every product of `ids` as `area` sells it: one query per layer, never one per product. */
export async function itemsInArea(
    db: Db,
    venueId: string,
    area: AreaPricing | null,
    products: readonly ProductRow[]
): Promise<Map<string, AreaItem>> {
    const ids = products.map((p) => p.id);
    const [venue, own] = await Promise.all([
        db.hospitalityPriceOverride.findMany({
            where: { venueId, productId: { in: ids } },
            select: { productId: true, price: true, available: true }
        }),
        area
            ? db.hospitalityAreaOverride.findMany({
                  where: { areaId: area.id, productId: { in: ids } },
                  select: {
                      productId: true,
                      price: true,
                      available: true,
                      listed: true,
                      schedule: true
                  }
              })
            : Promise.resolve([])
    ]);
    const venueBy = new Map(venue.map((o) => [o.productId, o]));
    const ownBy = new Map(own.map((o) => [o.productId, o]));
    return new Map(
        products.map((p) => {
            const item = areaItem(p, area, venueBy.get(p.id) ?? null, ownBy.get(p.id) ?? null);
            // The area's own hours for it ("not on the terrace after 16:00"), read total: unreadable is always.
            const hours = readSchedule(ownBy.get(p.id)?.schedule);
            return [p.id, hours ? { ...item, hours } : item];
        })
    );
}

const slotsSchema = z
    .array(
        z.object({
            productIds: z.array(z.string()).default([]),
            categoryIds: z.array(z.string()).default([])
        })
    )
    .catch([]);

/** A stored promotion row as the model reads it; unreadable slots read as none. */
export function readPromotion(row: Omit<Promotion, "slots"> & { slots: unknown }): Promotion {
    return { ...row, slots: slotsSchema.parse(row.slots ?? []) };
}

export const PROMOTION_SELECT = {
    id: true,
    name: true,
    kind: true,
    value: true,
    buy: true,
    pay: true,
    productIds: true,
    categoryIds: true,
    slots: true,
    days: true,
    fromMinute: true,
    toMinute: true,
    startsOn: true,
    endsOn: true,
    channels: true,
    code: true,
    manual: true,
    active: true,
    position: true,
    areaIds: true
} as const;

/**
 * Works the promotions on an open check out again and stores what changed.
 * Once any payment is taken the promotions stay as they were: a payment is
 * never left owing more, or less, than the check it paid.
 */
export async function repriceOrder(tx: Prisma.TransactionClient, orderId: string): Promise<void> {
    const order = await tx.hospitalityOrder.findUnique({
        where: { id: orderId },
        select: {
            venueId: true,
            tableId: true,
            areaId: true,
            promoCode: true,
            promoIds: true,
            status: true,
            channel: true,
            voucherId: true,
            covers: true,
            payments: { where: STANDING, select: { id: true }, take: 1 },
            lines: {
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
                    promoName: true,
                    setOf: true
                }
            }
        }
    });
    if (!order || order.payments.length > 0 || order.status === "paid" || order.status === "void")
        return;
    const [promotions, venue, products] = await Promise.all([
        tx.hospitalityPromotion.findMany({
            where: { venueId: order.venueId, active: true },
            select: PROMOTION_SELECT,
            orderBy: { position: "asc" },
            take: 200
        }),
        tx.hospitalityVenue.findUnique({
            where: { id: order.venueId },
            select: { promoStacking: true, timeZone: true, country: true }
        }),
        inVenueCatalog(order.venueId, () => tx.hospitalityProduct.findMany({
            where: { id: { in: order.lines.flatMap((l) => (l.productId ? [l.productId] : [])) } },
            select: { id: true, categoryId: true }
        }))
    ]);
    const category = new Map(products.map((p) => [p.id, p.categoryId]));
    // A delivery's fee is a line of the check but no dish: no offer takes anything off it.
    const feeLineId =
        order.channel === "delivery"
            ? ((
                  await tx.hospitalityDelivery.findUnique({
                      where: { orderId },
                      select: { feeLineId: true }
                  })
              )?.feeLineId ?? null)
            : null;
    // A dish chosen in a set menu costs nothing of its own: an offer counts the set menu, never its dishes.
    const lines: PromoLine[] = order.lines
        .filter((l) => l.id !== feeLineId && !l.setOf)
        .map((l) => ({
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
    const result = applyPromotions(lines, promotions.map(readPromotion), {
        channel: channelOf(order),
        zone: venueZone(venue ?? {}),
        code: order.promoCode,
        manualIds: order.promoIds,
        stacking: venue?.promoStacking,
        // The area the check is in now (its table's, or its brand): an offer for some areas reads it.
        areaId: (await areaOfOrder(tx, order))?.id ?? null
    });
    // The check's voucher takes its discount off what the promotions left alone (lib/voucher-pricing).
    const voucher = await voucherOnCheck(
        tx,
        { id: orderId, voucherId: order.voucherId, covers: order.covers },
        lines,
        new Set(result.lines.keys()),
        { channel: channelOf(order), zone: venueZone(venue ?? {}) }
    );
    const byLine = new Map(result.lines);
    for (const [id, off] of voucher?.lines ?? []) byLine.set(id, { off, name: voucher!.name });
    for (const line of order.lines) {
        const next = byLine.get(line.id) ?? { off: 0, name: "" };
        if (next.off === line.promoOff && next.name === line.promoName) continue;
        await tx.hospitalityOrderLine.update({
            where: { id: line.id },
            data: { promoOff: next.off, promoName: next.name }
        });
    }
    // After the offers: a free-delivery threshold counts what the dishes cost once they are taken off.
    if (order.channel === "delivery") await keepDeliveryFee(tx, orderId);
}

export interface RepriceChange {
    readonly lineId: string;
    readonly name: string;
    readonly quantity: number;
    readonly before: number;
    readonly after: number;
    readonly unitPrice: number;
    readonly surcharge: number;
    /** A set menu's own line, which is never "pending" (model/set-menus). */
    readonly set?: true;
    /** Its options at the new area's prices, when any changed. */
    readonly modifiers?: PricedModifier[];
}

export interface MovePreview {
    /** Lines not yet sent whose price changes in the new area. */
    readonly changes: readonly RepriceChange[];
    /** after - before over those lines (cents, may be negative). */
    readonly difference: number;
    /** Lines already sent: they keep their price. */
    readonly keptSent: number;
}

/**
 * What moving the lines of a check from its area to `to` would change: only
 * lines still unsent are repriced, at the new area's price and surcharge.
 * A product the new area does not sell keeps its price.
 */
export async function previewReprice(
    db: Db,
    venueId: string,
    lines: ReadonlyArray<{
        id: string;
        productId: string | null;
        name: string;
        unitPrice: number;
        quantity: number;
        modifiers: unknown;
        discount: unknown;
        status: string;
        sentAt: Date | null;
        surcharge: number;
        remakeOf: string | null;
        setOf?: string | null;
    }>,
    to: AreaPricing | null
): Promise<MovePreview> {
    // A set menu none of whose dishes has gone yet takes the new area's price like a line not sent;
    // its dishes cost nothing of their own and are never repriced.
    const open = lines.filter(
        (l) =>
            (l.status === "pending" || l.status === SET_STATUS) &&
            l.sentAt === null &&
            l.productId !== null &&
            l.remakeOf === null &&
            !l.setOf
    );
    const free = lines.filter((l) => l.setOf && !l.remakeOf);
    const sent = lines.filter(
        (l) => l.status !== "void" && !open.includes(l) && !free.includes(l)
    ).length;
    if (open.length === 0) return { changes: [], difference: 0, keptSent: sent };
    const products = await inVenueCatalog(venueId, () => db.hospitalityProduct.findMany({
        where: { id: { in: [...new Set(open.map((l) => l.productId as string))] } },
        select: {
            id: true,
            price: true,
            available: true,
            areaId: true,
            openPrice: true,
            modifiers: true,
            modifierSets: true,
            category: { select: { modifierSets: true } },
            dayPrices: true
        }
    }));
    // Today's price where a product has prices by day, as the line was charged (model/menu-days).
    const venue = await Promise.resolve()
        .then(() =>
            db.hospitalityVenue.findUnique({
                where: { id: venueId },
                select: { timeZone: true, country: true }
            })
        )
        .catch(() => null);
    const clock = clockAt(Date.now(), venueZone(venue ?? {}));
    const items = await itemsInArea(
        db,
        venueId,
        to,
        products.map((p) => ({ ...p, price: priceAt(p.price, readDayPrices(p.dayPrices), clock) }))
    );
    // Options with a price of their own in the new area (or the venue) are repriced with the dish.
    const library = await inVenueCatalog(venueId, () => sharedGroups(products.flatMap(setRefsOf)));
    const groupsOf = new Map(
        products.map((p) => [p.id, withShared(readGroups(p.modifiers), setRefsOf(p), library)])
    );
    const keys = [...(to ? [to.id] : []), venueId];
    // A product priced at sale keeps the amount typed for it; only the area's surcharge can change.
    const typed = new Set(products.filter((p) => p.openPrice).map((p) => p.id));
    const changes: RepriceChange[] = [];
    for (const line of open) {
        const item = items.get(line.productId as string);
        if (!item) continue;
        const unitPrice = typed.has(line.productId as string) ? line.unitPrice : item.price;
        const stored: PricedModifier[] = readModifiers(line.modifiers);
        const modifiers = repriceChosen(stored, groupsOf.get(line.productId as string) ?? [], keys);
        const optionsMoved = modifiers.some((m, i) => m.price !== stored[i]!.price);
        const priced = { unitPrice, quantity: line.quantity, taxRateBp: 0, modifiers };
        const surcharge = surchargeOf(unitWithModifiers(priced), line.quantity, to);
        if (unitPrice === line.unitPrice && surcharge === line.surcharge && !optionsMoved) continue;
        const was = {
            ...priced,
            modifiers: stored,
            unitPrice: line.unitPrice,
            surcharge: line.surcharge,
            discount: null
        };
        const now = { ...priced, surcharge, discount: null };
        changes.push({
            lineId: line.id,
            name: line.name,
            quantity: line.quantity,
            before: lineTotal(was),
            after: lineTotal(now),
            unitPrice,
            surcharge,
            ...(line.status === SET_STATUS ? { set: true as const } : {}),
            ...(optionsMoved ? { modifiers } : {})
        });
    }
    return {
        changes,
        difference: changes.reduce((s, c) => s + c.after - c.before, 0),
        keptSent: sent
    };
}

/** Applies a preview's new prices inside the move's transaction. */
export async function applyReprice(
    tx: Prisma.TransactionClient,
    preview: MovePreview
): Promise<void> {
    for (const c of preview.changes) {
        // Only while still unsent: a line fired between the preview and now keeps its price.
        await tx.hospitalityOrderLine.updateMany({
            where: { id: c.lineId, status: c.set ? SET_STATUS : "pending", sentAt: null },
            data: {
                unitPrice: c.unitPrice,
                surcharge: c.surcharge,
                ...(c.modifiers
                    ? { modifiers: c.modifiers as unknown as Prisma.InputJsonValue }
                    : {})
            }
        });
    }
}

/** A product's stored option groups read total: anything unreadable is none. */
function readGroups(raw: unknown): z.infer<typeof modifierGroupSchema>[] {
    const parsed = z.array(modifierGroupSchema).safeParse(raw ?? []);
    return parsed.success ? parsed.data : [];
}
