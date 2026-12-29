/**
 * Managing what things cost: a venue's areas and their price lists, its
 * promotions, its service charge and stacking rule, a product's selling
 * hours, and the promotions staff put on a check. Every change is audited and
 * published, so every till shows the new prices at once.
 */

import type { Approver } from "./approval";
import { Prisma } from "@polaris/db";
import { prisma } from "./catalog-owner";
import { HospitalityRefusal } from "./outcome";
import { publishHospitalityChange } from "./live";
import { readSchedule, venueZone } from "../model/availability";
import type { Promotion } from "../model/promotions";
import type { Schedule } from "../model/availability";
import { audit, LIVE, ownVenue, touchOrder, type Actor } from "./audit";
import { PROMOTION_SELECT, hoursOf, pricesOf, readPromotion, repriceOrder } from "./pricing";
import type { AreaHoursInput, AreaInput, AreaPricesInput, ChargesInput, OrderPromosInput, PromotionSaveInput } from "../model/pricing-schemas";

export interface AreaView {
    readonly id: string;
    readonly name: string;
    readonly floorLabel: string;
    readonly surchargeKind: string;
    readonly surchargeValue: number;
    readonly minimumSpend: number;
    readonly roomIds: string[];
    /** A delivery-only brand (no rooms). */
    readonly brand?: boolean;
    /** Product id -> the area's own price (cents). Products not here inherit the venue's. */
    readonly prices: Record<string, number>;
    /** Product id -> the hours it is sold in this area, on top of its own. Products not here sell whenever they do; absent on a cached copy from before. */
    readonly hours?: Record<string, Schedule>;
}

export interface PricingView {
    readonly venueId: string;
    readonly areas: AreaView[];
    readonly rooms: Array<{ id: string; name: string; areaId: string | null }>;
    readonly promotions: Array<Promotion & { roles: string[] }>;
    readonly serviceBp: number;
    readonly promoStacking: string;
    readonly timeZone: string;
    /** Minutes after midnight the business day ends. */
    readonly dayEndsAt: number;
    /** The zone happy hours actually use (the venue's, else its country's). */
    readonly zoneInUse: string;
}

export async function readPricing(venueId: string): Promise<PricingView> {
    const [venue, areas, rooms, promotions] = await Promise.all([
        prisma.hospitalityVenue.findUnique({ where: { id: venueId }, select: { serviceBp: true, promoStacking: true, timeZone: true, dayEndsAt: true, country: true } }),
        prisma.hospitalityArea.findMany({
            where: { venueId },
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            take: 100,
            select: { id: true, name: true, floorLabel: true, surchargeKind: true, surchargeValue: true, minimumSpend: true, brand: true, overrides: { where: { OR: [{ price: { not: null } }, { NOT: { schedule: { equals: Prisma.AnyNull } } }] }, select: { productId: true, price: true, schedule: true }, take: 5000 } }
        }),
        prisma.hospitalityRoom.findMany({ where: { venueId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: { id: true, name: true, areaId: true }, take: 100 }),
        prisma.hospitalityPromotion.findMany({ where: { venueId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: { ...PROMOTION_SELECT, roles: true }, take: 200 })
    ]);
    if (!venue) throw new HospitalityRefusal("orders.gone");
    return {
        venueId,
        areas: areas.map(({ overrides, ...a }) => ({
            ...a,
            roomIds: rooms.filter((r) => r.areaId === a.id).map((r) => r.id),
            prices: pricesOf(overrides),
            hours: hoursOf(overrides)
        })),
        rooms,
        promotions: promotions.map((p) => ({ ...readPromotion(p), roles: p.roles })),
        serviceBp: venue.serviceBp,
        promoStacking: venue.promoStacking,
        timeZone: venue.timeZone,
        dayEndsAt: venue.dayEndsAt,
        zoneInUse: venueZone(venue)
    };
}

/** Creates or renames an area and sets which rooms are in it. */
export async function saveArea(input: AreaInput, actor: Actor): Promise<string> {
    const { id, roomIds, venueId, ...data } = input;
    const saved = await prisma.$transaction(async (tx) => {
        if (id) {
            const found = await tx.hospitalityArea.findFirst({ where: { id, venueId }, select: { id: true } });
            if (!found) throw new HospitalityRefusal("orders.gone");
        }
        const row = id ? await tx.hospitalityArea.update({ where: { id }, data, select: { id: true } }) : await tx.hospitalityArea.create({ data: { ...data, venueId }, select: { id: true } });
        await tx.hospitalityRoom.updateMany({ where: { venueId, areaId: row.id, id: { notIn: roomIds } }, data: { areaId: null } });
        if (roomIds.length) await tx.hospitalityRoom.updateMany({ where: { venueId, id: { in: roomIds } }, data: { areaId: row.id } });
        await audit(tx, actor, { venueId, kind: "area.save", payload: { id: row.id, ...data, roomIds } });
        return row.id;
    });
    publishHospitalityChange({ venueId, actorId: actor.id, topic: "menu" });
    return saved;
}

/** Removes an area: its rooms go back to the venue's prices; checks already open keep theirs. */
export async function deleteArea(areaId: string, actor: Actor): Promise<void> {
    const area = await prisma.hospitalityArea.findUnique({ where: { id: areaId }, select: { venueId: true, name: true } });
    if (!area) return;
    await prisma.$transaction(async (tx) => {
        await tx.hospitalityRoom.updateMany({ where: { areaId }, data: { areaId: null } });
        await tx.hospitalityArea.delete({ where: { id: areaId } });
        await audit(tx, actor, { venueId: area.venueId, kind: "area.delete", payload: { id: areaId, name: area.name } });
    });
    publishHospitalityChange({ venueId: area.venueId, actorId: actor.id, topic: "menu" });
}

/**
 * Sets area prices (one, or a whole bulk change) and answers what each was,
 * so the screen can undo it with the same call.
 */
export async function setAreaPrices(input: AreaPricesInput, actor: Actor): Promise<Array<{ productId: string; price: number | null }>> {
    const area = await prisma.hospitalityArea.findUnique({ where: { id: input.areaId }, select: { venueId: true } });
    if (!area) throw new HospitalityRefusal("orders.gone");
    const ids = input.prices.map((p) => p.productId);
    const before = await prisma.hospitalityAreaOverride.findMany({ where: { areaId: input.areaId, productId: { in: ids } }, select: { productId: true, price: true } });
    const was = new Map(before.map((b) => [b.productId, b.price]));
    const changes = input.prices.filter((p) => (was.get(p.productId) ?? null) !== p.price);
    if (changes.length === 0) return [];
    await prisma.$transaction(async (tx) => {
        for (const c of changes) {
            await tx.hospitalityAreaOverride.upsert({
                where: { areaId_productId: { areaId: input.areaId, productId: c.productId } },
                create: { areaId: input.areaId, productId: c.productId, price: c.price },
                update: { price: c.price }
            });
        }
        await audit(tx, actor, { venueId: area.venueId, kind: "area.prices", payload: { areaId: input.areaId, changes: changes.map((c) => ({ ...c, was: was.get(c.productId) ?? null })) } });
    });
    publishHospitalityChange({ venueId: area.venueId, actorId: actor.id, topic: "menu" });
    return changes.map((c) => ({ productId: c.productId, price: was.get(c.productId) ?? null }));
}

/**
 * A product's hours in one area ("not on the terrace after 16:00"), or null
 * to take them off. The row keeps any price and listing the area gave it; a
 * new row on a subset or own menu is not listed, so giving hours never adds a
 * product to a menu it was not on. Answers what it was, for the undo.
 */
export async function setAreaHours(input: AreaHoursInput, actor: Actor): Promise<{ schedule: Schedule | null }> {
    const area = await prisma.hospitalityArea.findUnique({ where: { id: input.areaId }, select: { venueId: true, menuMode: true } });
    if (!area) throw new HospitalityRefusal("orders.gone");
    const product = await prisma.hospitalityProduct.findUnique({ where: { id: input.productId }, select: { id: true } });
    if (!product) throw new HospitalityRefusal("orders.gone");
    const key = { areaId_productId: { areaId: input.areaId, productId: input.productId } };
    const before = await prisma.hospitalityAreaOverride.findUnique({ where: key, select: { schedule: true } });
    const was = readSchedule(before?.schedule);
    if (JSON.stringify(was) === JSON.stringify(input.schedule)) return { schedule: was };
    const schedule = input.schedule === null ? Prisma.DbNull : (input.schedule as Prisma.InputJsonValue);
    await prisma.$transaction(async (tx) => {
        await tx.hospitalityAreaOverride.upsert({
            where: key,
            create: { areaId: input.areaId, productId: input.productId, schedule, listed: area.menuMode === "shared" },
            update: { schedule }
        });
        await audit(tx, actor, { venueId: area.venueId, kind: "area.hours", payload: { areaId: input.areaId, productId: input.productId, schedule: input.schedule, was } });
    });
    publishHospitalityChange({ venueId: area.venueId, actorId: actor.id, topic: "menu" });
    return { schedule: was };
}

export async function savePromotion(input: PromotionSaveInput, actor: Actor): Promise<string> {
    const { promotion, venueId, id } = input;
    const data = { ...promotion, slots: promotion.slots as Prisma.InputJsonValue };
    const saved = await prisma.$transaction(async (tx) => {
        if (id && !(await tx.hospitalityPromotion.findFirst({ where: { id, venueId }, select: { id: true } }))) throw new HospitalityRefusal("orders.gone");
        const row = id ? await tx.hospitalityPromotion.update({ where: { id }, data, select: { id: true } }) : await tx.hospitalityPromotion.create({ data: { ...data, venueId }, select: { id: true } });
        await audit(tx, actor, { venueId, kind: "promotion.save", payload: { id: row.id, ...promotion } });
        return row.id;
    });
    publishHospitalityChange({ venueId, actorId: actor.id, topic: "menu" });
    return saved;
}

export async function deletePromotion(promotionId: string, actor: Actor): Promise<void> {
    const row = await prisma.hospitalityPromotion.findUnique({ where: { id: promotionId }, select: { venueId: true, name: true } });
    if (!row) return;
    await prisma.$transaction(async (tx) => {
        await tx.hospitalityPromotion.delete({ where: { id: promotionId } });
        await audit(tx, actor, { venueId: row.venueId, kind: "promotion.delete", payload: { id: promotionId, name: row.name } });
    });
    publishHospitalityChange({ venueId: row.venueId, actorId: actor.id, topic: "menu" });
}

export async function saveCharges(input: ChargesInput, actor: Actor): Promise<void> {
    const { venueId, ...data } = input;
    await prisma.$transaction(async (tx) => {
        await tx.hospitalityVenue.update({ where: { id: venueId }, data, select: { id: true } });
        await audit(tx, actor, { venueId, kind: "venue.charges", payload: data });
    });
    publishHospitalityChange({ venueId, actorId: actor.id, topic: "menu" });
}

export async function setSchedule(productId: string, schedule: Schedule | null, actorId: string): Promise<void> {
    await prisma.hospitalityProduct.update({ where: { id: productId }, data: { schedule: schedule ? (schedule as Prisma.InputJsonValue) : Prisma.DbNull }, select: { id: true } });
    publishHospitalityChange({ venueId: null, actorId, topic: "menu" });
}

export type ApprovePromotion = (venueId: string, roles: readonly string[]) => Promise<Approver | null>;

/**
 * The code and the manual promotions on a check. A manual promotion limited
 * to some roles needs someone of those roles (their PIN, or a manager's
 * account); the promotions are worked out again at once.
 */
export async function setOrderPromotions(input: OrderPromosInput, actor: Actor, approve: ApprovePromotion): Promise<void> {
    const order = await prisma.hospitalityOrder.findUnique({ where: { id: input.orderId }, select: { venueId: true, status: true, promoIds: true } });
    if (!order) throw new HospitalityRefusal("orders.gone");
    ownVenue(actor, order.venueId);
    if (!LIVE.includes(order.status)) throw new HospitalityRefusal("orders.closed");
    const added = input.promoIds.filter((p) => !order.promoIds.includes(p));
    const chosen = await prisma.hospitalityPromotion.findMany({ where: { id: { in: input.promoIds }, venueId: order.venueId, manual: true, active: true }, select: { id: true, roles: true } });
    if (chosen.length !== input.promoIds.length) throw new HospitalityRefusal("orders.changed");
    const roles = [...new Set(chosen.filter((c) => added.includes(c.id)).flatMap((c) => c.roles))];
    const approvedBy = roles.length ? await approve(order.venueId, roles) : null;
    if (input.code && !(await prisma.hospitalityPromotion.count({ where: { venueId: order.venueId, code: input.code, active: true } }))) {
        throw new HospitalityRefusal("promotions.unknownCode");
    }
    await prisma.$transaction(async (tx) => {
        await touchOrder(tx, input.orderId, actor);
        await tx.hospitalityOrder.update({ where: { id: input.orderId }, data: { promoCode: input.code, promoIds: input.promoIds } });
        await repriceOrder(tx, input.orderId);
        await audit(tx, actor, { venueId: order.venueId, orderId: input.orderId, kind: "order.promotions", payload: { code: input.code, promoIds: input.promoIds, approvedBy } });
    });
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
}
