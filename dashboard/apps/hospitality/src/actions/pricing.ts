"use server";

/**
 * Areas and their prices, offers, charges and selling hours (managers), and
 * the offers on a check and the price preview of a move (staff).
 */

import { z } from "zod";
import * as orders from "../lib/orders";
import * as admin from "../lib/pricing-admin";
import type { MovePreview } from "../lib/pricing";
import type { Schedule } from "../model/availability";
import { promotionApprover } from "../lib/approval";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { scoped } from "../lib/reach";
import { areaHoursInput, areaInput, areaPricesInput, chargesInput, movePreviewInput, orderPromosInput, promotionInput, scheduleInput } from "../model/pricing-schemas";

const venueOnly = z.object({ venueId: z.string().uuid() });
const idOnly = z.object({ id: z.string().uuid() });

export async function readPricingAction(raw: unknown): Promise<Outcome<{ pricing: admin.PricingView }>> {
    const input = venueOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", scoped(input.data, async () => ({ pricing: await admin.readPricing(input.data.venueId) })));
}

export async function saveAreaAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = areaInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", scoped(input.data, async (user) => ({ id: await admin.saveArea(input.data, user) }), { areaId: input.data.id }));
}

export async function deleteAreaAction(raw: unknown): Promise<Outcome<object>> {
    const input = idOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", scoped(input.data, async (user) => (await admin.deleteArea(input.data.id, user), {}), { areaId: input.data.id }));
}

/** Answers the prices as they were, for undo. */
export async function setAreaPricesAction(raw: unknown): Promise<Outcome<{ before: Array<{ productId: string; price: number | null }> }>> {
    const input = areaPricesInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", scoped(input.data, async (user) => ({ before: await admin.setAreaPrices(input.data, user) })));
}

/** A product's hours in one area; answers what they were, so the screen can put them back. */
export async function setAreaHoursAction(raw: unknown): Promise<Outcome<{ schedule: Schedule | null }>> {
    const input = areaHoursInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", scoped(input.data, (user) => admin.setAreaHours(input.data, user)));
}

export async function savePromotionAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = promotionInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", scoped(input.data, async (user) => ({ id: await admin.savePromotion(input.data, user) }), { promotionId: input.data.id }));
}

export async function deletePromotionAction(raw: unknown): Promise<Outcome<object>> {
    const input = idOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", scoped(input.data, async (user) => (await admin.deletePromotion(input.data.id, user), {}), { promotionId: input.data.id }));
}

export async function saveChargesAction(raw: unknown): Promise<Outcome<object>> {
    const input = chargesInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", scoped(input.data, async (user) => (await admin.saveCharges(input.data, user), {})));
}

export async function setScheduleAction(raw: unknown): Promise<Outcome<object>> {
    const input = scheduleInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", async (user) => (await admin.setSchedule(input.data.productId, input.data.schedule, user.id), {}));
}

export async function setOrderPromotionsAction(raw: unknown): Promise<Outcome<object>> {
    const input = orderPromosInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => (await admin.setOrderPromotions(input.data, user, promotionApprover(user, input.data.pin)), {}), "service");
}

export async function previewMoveAction(raw: unknown): Promise<Outcome<{ preview: MovePreview }>> {
    const input = movePreviewInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => ({ preview: await orders.previewMove(input.data.orderId, input.data.tableId, user) }), "service");
}
