/**
 * What the customer and loyalty screens send. A customer's id is made by the
 * screen, so a retried save makes one customer. Marketing consent is an
 * explicit yes: it is false unless the screen sends true.
 */

import { z } from "zod";
import { LOYALTY_KINDS } from "./loyalty";

const id = z.string().uuid();

export const customerInput = z.object({
    id,
    venueId: id,
    name: z.string().trim().min(1).max(120),
    phone: z.string().trim().max(40).default(""),
    email: z.union([z.literal(""), z.string().trim().toLowerCase().email().max(200)]).default(""),
    note: z.string().trim().max(500).default(""),
    allergies: z.string().trim().max(300).default(""),
    marketingConsent: z.boolean().default(false)
});
export type CustomerInput = z.infer<typeof customerInput>;

/** A search at the till: a name, a phone or a card code, typed or scanned. */
export const customerSearchInput = z.object({
    venueId: id,
    query: z.string().trim().max(120).default(""),
    take: z.number().int().min(1).max(50).default(20)
});
export type CustomerSearchInput = z.infer<typeof customerSearchInput>;

/** The customers list: a search, and the page after `after` (the last name and id shown). */
export const customerListInput = z.object({
    venueId: id.nullable(),
    query: z.string().trim().max(120).default(""),
    take: z.number().int().min(1).max(100).default(50),
    after: z.object({ name: z.string().max(120), id }).nullable().default(null)
});
export type CustomerListInput = z.infer<typeof customerListInput>;

export const customerOnly = z.object({ venueId: id, customerId: id });
export type CustomerOnly = z.infer<typeof customerOnly>;

/** Put a customer on a check, or take them off it (null). */
export const attachInput = z.object({ orderId: id, customerId: id.nullable(), version: z.number().int().min(0).optional() });
export type AttachInput = z.infer<typeof attachInput>;

/** Redeem points on a check (`points`), or a stamp card for a free item (`lineId`, or the best one). */
export const redeemInput = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("points"), orderId: id, points: z.number().int().min(1).max(10_000_000), version: z.number().int().min(0).optional() }),
    z.object({ kind: z.literal("stamps"), orderId: id, lineId: id.nullable().default(null), version: z.number().int().min(0).optional() })
]);
export type RedeemInput = z.infer<typeof redeemInput>;

export const programInput = z.object({
    venueId: id,
    kind: z.enum(LOYALTY_KINDS),
    pointsPerEuro: z.number().int().min(1).max(100),
    centsPer100: z.number().int().min(1).max(100_000),
    minRedeem: z.number().int().min(1).max(100_000),
    stampsForReward: z.number().int().min(2).max(50),
    stampCategoryIds: z.array(id).max(200).default([])
});
export type ProgramInput = z.infer<typeof programInput>;

/** Share another venue's customers and program (its id), or keep this venue's own (null). */
export const groupInput = z.object({ venueId: id, groupVenueId: id.nullable() });
export type GroupInput = z.infer<typeof groupInput>;

export const cardTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{32}$/);
