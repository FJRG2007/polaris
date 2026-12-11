/**
 * What the pricing screens send: areas, their price lists, promotions, the
 * venue's charges, a product's selling hours, and the promotions on a check.
 */

import { z } from "zod";
import { scheduleSchema } from "./availability";
import { promotionSchema, STACKING } from "./promotions";

const id = z.string().uuid();
const cents = z.number().int().min(0).max(100_000_000);

export const areaInput = z.object({
    id: id.optional(),
    venueId: id,
    name: z.string().trim().min(1).max(40),
    floorLabel: z.string().trim().max(40).default(""),
    surchargeKind: z.enum(["none", "percent", "amount"]).default("none"),
    surchargeValue: z.number().int().min(0).max(1_000_000).default(0),
    minimumSpend: cents.default(0),
    roomIds: z.array(id).max(50).default([]),
    /** A delivery-only brand: no rooms, picked on a takeaway or delivery. Absent: kept as it is. */
    brand: z.boolean().optional()
}).refine((v) => !(v.brand && v.roomIds.length > 0), { path: ["roomIds"], message: "brandRooms" });
export type AreaInput = z.infer<typeof areaInput>;

/** Area prices to set; `price` null goes back to the venue's. */
export const areaPricesInput = z.object({
    areaId: id,
    prices: z.array(z.object({ productId: id, price: cents.nullable() })).min(1).max(5000)
});
export type AreaPricesInput = z.infer<typeof areaPricesInput>;

export const promotionInput = z.object({ id: id.optional(), venueId: id, promotion: promotionSchema });
export type PromotionSaveInput = z.infer<typeof promotionInput>;

export const chargesInput = z.object({
    venueId: id,
    serviceBp: z.number().int().min(0).max(3_000),
    promoStacking: z.enum(STACKING),
    timeZone: z.string().trim().max(60).default(""),
    /** Minutes after midnight the business day ends (06:00 by default). */
    dayEndsAt: z.number().int().min(0).max(1439).default(360)
});
export type ChargesInput = z.infer<typeof chargesInput>;

export const scheduleInput = z.object({ productId: id, schedule: scheduleSchema.nullable() });

/** A product's hours in one area, on top of its own; null takes them off (it sells whenever the product does). */
export const areaHoursInput = z.object({ areaId: id, productId: id, schedule: scheduleSchema.nullable() });
export type AreaHoursInput = z.infer<typeof areaHoursInput>;

export const orderPromosInput = z.object({
    orderId: id,
    code: z.string().trim().toUpperCase().max(30).default(""),
    promoIds: z.array(id).max(20).default([]),
    pin: z.string().regex(/^\d{4,8}$/).optional()
});
export type OrderPromosInput = z.infer<typeof orderPromosInput>;

export const movePreviewInput = z.object({ orderId: id, tableId: id });
