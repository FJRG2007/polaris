/**
 * Inputs of delivery orders. The order's id is made by the device, like any
 * order's, so the delivery opened with it lands once however often it is
 * replayed; a step names where it comes from and where it goes, so a replay
 * of a step already taken changes nothing.
 */

import { z } from "zod";
import { DELIVERY_PAYMENTS, DELIVERY_STATUSES } from "./delivery";

const id = z.string().uuid();
const cents = z.number().int().min(0).max(10_000_000);
const short = (max: number) => z.string().trim().max(max).default("");

/** Who it is for, where it goes, when, and how it is paid. */
export const deliveryDetails = z.object({
    name: z.string().trim().min(1).max(60),
    phone: short(30),
    street: short(120),
    number: short(20),
    floor: short(40),
    postcode: short(12),
    city: short(60),
    notes: short(300),
    /** ISO time the customer wants it; null is as soon as possible. */
    wantedAt: z.string().datetime({ offset: true }).nullable().default(null),
    payment: z.enum(DELIVERY_PAYMENTS).default("cash"),
    /** Cash: the note the customer pays with, so the driver carries the change (0: exact or not said). */
    changeFor: cents.default(0)
});
export type DeliveryDetails = z.infer<typeof deliveryDetails>;

/** A step on the board. `paymentId` is the device's, for the payment taken at the door on delivered. */
export const deliveryStepInput = z.object({
    orderId: id,
    from: z.enum(DELIVERY_STATUSES),
    to: z.enum(DELIVERY_STATUSES).exclude(["canceled"]),
    paymentId: id.optional()
});
export type DeliveryStepInput = z.infer<typeof deliveryStepInput>;

/** Who takes it; null takes the driver off. */
export const deliveryDriverInput = z.object({ orderId: id, driverId: id.nullable() });

/** The customer's details corrected after the order was taken. */
export const deliveryEditInput = z.object({ orderId: id, details: deliveryDetails });

/** Canceling: what the kitchen already has needs a reason and a manager, as voiding a check does. */
export const deliveryCancelInput = z.object({
    orderId: id,
    reason: z.string().trim().max(120).default(""),
    pin: z.string().trim().regex(/^\d{4,8}$/).optional()
});

export const deliveryBoardInput = z.object({ venueId: id.nullable() });

/** A repeat customer looked up by phone: at least three digits. */
export const deliveryCustomerInput = z.object({ venueId: id, phone: z.string().trim().min(3).max(30) });

export const deliveryOrderOnly = z.object({ orderId: id });

/** The venue's delivery terms; 0 turns each off. */
export const deliveryTermsInput = z.object({ venueId: id, fee: cents, freeOver: cents, minimum: cents });
export type DeliveryTermsInput = z.infer<typeof deliveryTermsInput>;
